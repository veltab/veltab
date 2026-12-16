// Package httpapi serves the REST API, takeover/CDP proxies, MCP
// endpoint, and the embedded management UI.
package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/auth"
	"github.com/veltab/veltab/internal/cdp"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/contract"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

// Server wires all HTTP surfaces.
type Server struct {
	Cfg      config.Config
	Store    *store.Store
	Profiles *profile.Service
	Docker   *dockerapi.Client
	Geo      *geo.Detector
	Lease    *lease.Manager
	Auth     *auth.Service
	Audit    *audit.Log
	UI       http.Handler

	mu         sync.Mutex
	loginFails map[string][]time.Time
	cdpSockets map[string]map[net.Conn]bool
	engineMu   sync.Mutex
	engineAt   time.Time
	engineRel  struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
	}
}

// New builds the HTTP handler.
func (s *Server) Handler() http.Handler {
	s.loginFails = map[string][]time.Time{}
	s.cdpSockets = map[string]map[net.Conn]bool{}
	s.Lease.OnHumanAcquire = s.dropCDPSockets
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/login", s.handleLogin)
	mux.HandleFunc("POST /api/logout", s.handleLogout)
	mux.HandleFunc("/", s.route)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		mux.ServeHTTP(w, r)
	})
}

func (s *Server) dropCDPSockets(profileID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for conn := range s.cdpSockets[profileID] {
		_ = conn.Close()
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// writeError emits the AIP-193 google.rpc.Status shape shared with
// Veltab Cloud: {error:{code,message,status}} (see contract.json).
func writeError(w http.ResponseWriter, status int, message string) {
	writeErrorReason(w, status, "", "", message)
}

// writeErrorReason additionally sets the canonical status name and a
// machine-readable ErrorInfo reason (e.g. PROFILE_NAME_EXISTS).
func writeErrorReason(w http.ResponseWriter, status int, aipStatus, reason, message string) {
	if aipStatus == "" {
		aipStatus = contract.HTTPErrorStatus[status]
	}
	if aipStatus == "" {
		aipStatus = "INTERNAL"
	}
	body := map[string]any{
		"code":    status,
		"message": message,
		"status":  aipStatus,
	}
	if reason != "" {
		body["details"] = []map[string]any{{
			"@type":    "type.googleapis.com/google.rpc.ErrorInfo",
			"reason":   reason,
			"domain":   "veltab.app",
			"metadata": map[string]string{},
		}}
	}
	writeJSON(w, status, map[string]any{"error": body})
}

func readJSON(r *http.Request, out any) {
	_ = readJSONLimit(r, out, 1<<20)
}

// readJSONLimit reads and decodes a JSON body, reporting an
// explicit error when the body exceeds limit bytes or is not
// valid JSON, instead of silently truncating.
func readJSONLimit(r *http.Request, out any, limit int64) error {
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return err
	}
	if int64(len(body)) > limit {
		return fmt.Errorf("request body too large: limit is %d bytes", limit)
	}
	if len(body) == 0 {
		return nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("invalid JSON body: %w", err)
	}
	return nil
}

// identity resolves the caller from signed cloud node key, API key,
// scoped CDP token, or session cookie.
func (s *Server) identity(r *http.Request, parts []string) (auth.Identity, bool) {
	// 1. Signed Veltab Cloud control-plane request.
	if r.Header.Get("X-Veltab-Signature") != "" {
		var body []byte
		if !isWebSocketUpgrade(r) && r.Body != nil {
			var err error
			body, err = io.ReadAll(io.LimitReader(r.Body, 16<<20))
			if err != nil {
				return auth.Identity{}, false
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		if id, ok := s.Auth.CloudIdentity(r, body); ok {
			return id, true
		}
		return auth.Identity{}, false
	}
	// 2. Self-hosted API key.
	if id, ok := s.Auth.APIKeyIdentity(r); ok {
		return id, true
	}
	// 3. Scoped short-lived CDP WebSocket token (/cdp/{id}/ws/...).
	if len(parts) >= 3 && parts[0] == "cdp" && parts[2] == "ws" {
		if tok := r.URL.Query().Get("token"); tok != "" {
			if id, ok := s.Auth.ParseCDPToken(tok, parts[1]); ok {
				return id, true
			}
		}
	}
	// 4. Scoped short-lived takeover token (/takeover/{id}/...),
	// presented in the URL or the cookie set from it. This is
	// what takeover URLs carry instead of a VNC password.
	if len(parts) >= 2 && parts[0] == "takeover" {
		tok := r.URL.Query().Get("token")
		if tok == "" {
			if cookie, err := r.Cookie("fp_takeover"); err == nil {
				tok = cookie.Value
			}
		}
		if tok != "" {
			if id, ok := s.Auth.ParseTakeoverToken(tok, parts[1]); ok {
				return id, true
			}
		}
	}
	// 5. Console session cookie.
	cookie, err := r.Cookie("fp_session")
	if err != nil {
		return auth.Identity{}, false
	}
	username, ver, ok := s.Auth.ParseSessionWithVersion(cookie.Value)
	if !ok {
		return auth.Identity{}, false
	}
	if username == "admin" {
		return auth.Identity{Username: "admin", Role: "admin", Profiles: []string{"*"}}, true
	}
	user := s.Store.UserByName(username)
	if user == nil {
		return auth.Identity{}, false
	}
	if ver != "" && ver != auth.PasswordFingerprint(user.PasswordHash) {
		return auth.Identity{}, false
	}
	return auth.Identity{Username: user.Username, Role: user.Role, Profiles: user.Profiles}, true
}

func (s *Server) isHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return s.Cfg.TrustProxyHeaders && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	readJSON(r, &body)
	if body.Username == "" {
		body.Username = "admin"
	}
	ip := clientIP(r, s.Cfg.TrustProxyHeaders)
	key := ip + ":" + body.Username
	ipKey := "ip:" + ip
	now := time.Now()
	s.mu.Lock()
	// Prune stale buckets opportunistically and hard-cap map size.
	if len(s.loginFails) > 512 {
		for k, times := range s.loginFails {
			kept := times[:0]
			for _, t := range times {
				if now.Sub(t) < time.Minute {
					kept = append(kept, t)
				}
			}
			if len(kept) == 0 {
				delete(s.loginFails, k)
			} else {
				s.loginFails[k] = kept
			}
		}
		for k := range s.loginFails {
			if len(s.loginFails) <= 1024 {
				break
			}
			delete(s.loginFails, k)
		}
	}
	pruneRecent := func(k string) []time.Time {
		kept := s.loginFails[k][:0]
		for _, t := range s.loginFails[k] {
			if now.Sub(t) < time.Minute {
				kept = append(kept, t)
			}
		}
		if len(kept) == 0 {
			delete(s.loginFails, k)
		} else {
			s.loginFails[k] = kept
		}
		return kept
	}
	recent := pruneRecent(key)
	ipRecent := pruneRecent(ipKey)
	blocked := len(recent) >= 10 || len(ipRecent) >= 30
	s.mu.Unlock()
	if blocked {
		writeError(w, http.StatusTooManyRequests, "too many login attempts")
		return
	}
	ok := false
	passHash := ""
	if body.Username == "admin" {
		ok = subtleEqual(body.Password, s.Cfg.AdminPassword)
	} else if user := s.Store.UserByName(body.Username); user != nil {
		ok = auth.VerifyPassword(body.Password, user.PasswordHash)
		passHash = user.PasswordHash
	}
	if !ok {
		s.mu.Lock()
		s.loginFails[key] = append(s.loginFails[key], now)
		s.loginFails[ipKey] = append(s.loginFails[ipKey], now)
		s.mu.Unlock()
		writeError(w, http.StatusUnauthorized, "wrong username or password")
		return
	}
	s.Audit.Record(body.Username, "login", nil)
	http.SetCookie(w, &http.Cookie{
		Name:     "fp_session",
		Value:    s.Auth.MakeSessionForUser(body.Username, passHash),
		Path:     "/",
		HttpOnly: true,
		Secure:   s.isHTTPS(r),
		SameSite: http.SameSiteStrictMode,
		MaxAge:   7 * 86400,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name: "fp_session", Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: s.isHTTPS(r), SameSite: http.SameSiteStrictMode,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func clientIP(r *http.Request, trustProxy bool) string {
	if trustProxy {
		if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
			return cf
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			if first, _, ok := strings.Cut(xff, ","); ok {
				return strings.TrimSpace(first)
			}
			return xff
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func subtleEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	var diff byte
	for i := range a {
		diff |= a[i] ^ b[i]
	}
	return diff == 0
}

func (s *Server) route(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	// Static UI assets and the SPA shell are public; data APIs below
	// require authentication.
	isAPI := len(parts) > 0 && (parts[0] == "api" || parts[0] == "v1" || parts[0] == "mcp" ||
		parts[0] == "takeover" || parts[0] == "cdp" || parts[0] == "camera")
	if !isAPI && s.UI != nil {
		if r.URL.Path == "/" || strings.Contains(parts[len(parts)-1], ".") {
			s.UI.ServeHTTP(w, r)
			return
		}
	}
	id, ok := s.identity(r, parts)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	ctx := r.Context()
	switch {
	case r.URL.Path == "/api/me":
		writeJSON(w, http.StatusOK, map[string]any{"user": map[string]any{
			"username": id.Username, "role": id.Role, "profiles": id.Profiles,
		}})
	case r.URL.Path == "/api/audit":
		if id.Role != "admin" {
			writeError(w, http.StatusForbidden, "admin only")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"entries": s.Audit.Recent(200)})
	case r.URL.Path == "/mcp" && r.Method == http.MethodPost:
		if id.Role != "admin" {
			writeError(w, http.StatusForbidden, "MCP requires admin/API key")
			return
		}
		s.handleMCP(w, r)
	case r.URL.Path == "/api/geo":
		if !id.CanOperate() {
			writeError(w, http.StatusForbidden, "viewer role cannot probe proxies")
			return
		}
		result, err := s.Geo.Detect(ctx, r.URL.Query().Get("proxy"),
			r.URL.Query().Has("force"))
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"geo": result})
	case r.URL.Path == "/api/engine-check":
		s.handleEngineCheck(w, r)
	case r.URL.Path == "/api/backup":
		s.handleBackup(w, r, id)
	case r.URL.Path == "/api/restore":
		s.handleRestore(w, r, id)
	case r.URL.Path == "/api/profiles/batch" || r.URL.Path == "/v1/profiles:batch":
		s.handleBatch(w, r, id)
	case (r.URL.Path == "/api/profiles" || r.URL.Path == "/v1/profiles") && r.Method == http.MethodGet:
		var accessible []*store.Profile
		for _, p := range s.Store.Profiles() {
			if id.CanAccess(p.ID) {
				accessible = append(accessible, p)
			}
		}
		out := s.Profiles.Statuses(ctx, accessible)
		if out == nil {
			out = []profile.Status{}
		}
		writeJSON(w, http.StatusOK, map[string]any{"profiles": out})
	case (r.URL.Path == "/api/profiles" || r.URL.Path == "/v1/profiles") && r.Method == http.MethodPost:
		s.handleCreateProfile(w, r, id)
	case len(parts) >= 3 && parts[0] == "api" && parts[1] == "profiles":
		s.handleProfile(w, r, id, parts)
	case len(parts) >= 3 && parts[0] == "v1" && parts[1] == "profiles":
		s.handleV1Profile(w, r, id, parts)
	case len(parts) >= 2 && parts[0] == "takeover":
		s.handleTakeoverProxy(w, r, id, parts)
	case len(parts) == 2 && parts[0] == "camera":
		s.handleCameraProxy(w, r, id, parts[1])
	case len(parts) >= 3 && parts[0] == "cdp":
		s.handleCDPProxy(w, r, id, parts)
	default:
		if s.UI != nil && r.Method == http.MethodGet {
			s.UI.ServeHTTP(w, r)
			return
		}
		writeError(w, http.StatusNotFound, "not found")
	}
}

func (s *Server) handleEngineCheck(w http.ResponseWriter, r *http.Request) {
	s.engineMu.Lock()
	if !s.engineAt.IsZero() && time.Since(s.engineAt) < time.Hour {
		rel := s.engineRel
		s.engineMu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"bundled": BrowserVersion, "latest": rel.TagName, "url": rel.HTMLURL,
		})
		return
	}
	s.engineMu.Unlock()

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://api.github.com/repos/adryfish/fingerprint-chromium/releases/latest", nil)
	req.Header.Set("User-Agent", "veltab")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeError(w, http.StatusBadGateway, fmt.Sprintf("upstream returned %d", resp.StatusCode))
		return
	}
	var rel struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&rel); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.engineMu.Lock()
	s.engineRel = rel
	s.engineAt = time.Now()
	s.engineMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"bundled": BrowserVersion, "latest": rel.TagName, "url": rel.HTMLURL,
	})
}

// BrowserVersion is set at build time via -ldflags, defaulting to
// the version pinned in image/browser/Dockerfile.
var BrowserVersion = "150.0.7871.186"

func (s *Server) handleBackup(w http.ResponseWriter, r *http.Request, id auth.Identity) {
	if id.Role != "admin" {
		writeError(w, http.StatusForbidden, "admin only")
		return
	}
	password := ""
	if r.Method == http.MethodPost {
		var body struct {
			Password string `json:"password"`
		}
		readJSON(r, &body)
		password = body.Password
	}
	filename := "veltab-backup-" + time.Now().UTC().Format("2006-01-02") + ".tar.gz"
	if password != "" {
		data, err := s.Profiles.Backup(r.Context(), password)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		filename += ".enc"
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		_, _ = w.Write(data)
		s.Audit.Record(id.Username, "backup", map[string]any{"encrypted": true})
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
	if err := s.Profiles.BackupTo(r.Context(), w, ""); err != nil {
		// Headers already sent; log or return if nothing written yet.
		return
	}
	s.Audit.Record(id.Username, "backup", map[string]any{"encrypted": false})
}

func (s *Server) handleRestore(w http.ResponseWriter, r *http.Request, id auth.Identity) {
	if id.Role != "admin" {
		writeError(w, http.StatusForbidden, "admin only")
		return
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, (512<<20)+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(data) > 512<<20 {
		writeError(w, http.StatusRequestEntityTooLarge, "backup exceeds 512 MB limit")
		return
	}
	overwrite := false
	if raw := r.URL.Query().Get("overwrite"); raw != "" {
		parsed, parseErr := strconv.ParseBool(raw)
		if parseErr != nil {
			writeError(w, http.StatusBadRequest, "overwrite must be true or false")
			return
		}
		overwrite = parsed
	}
	restored, skipped, err := s.Profiles.Restore(r.Context(), data,
		r.Header.Get("x-backup-password"), overwrite)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if restored == nil {
		restored = []string{}
	}
	if skipped == nil {
		skipped = []string{}
	}
	s.Audit.Record(id.Username, "restore", map[string]any{"restored": restored})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "restored": restored, "skipped": skipped,
	})
}

func (s *Server) handleBatch(w http.ResponseWriter, r *http.Request, id auth.Identity) {
	if !id.CanOperate() {
		writeError(w, http.StatusForbidden, "viewer role is read-only")
		return
	}
	var body struct {
		Action string   `json:"action"`
		IDs    []string `json:"ids"`
	}
	readJSON(r, &body)
	if body.Action != "start" && body.Action != "stop" && body.Action != "delete" {
		writeError(w, http.StatusBadRequest, "action must be start, stop or delete")
		return
	}
	// Batch delete must name its targets explicitly; an empty ids
	// list never means "delete everything" (parity with Cloud).
	if body.Action == "delete" && len(body.IDs) == 0 {
		writeError(w, http.StatusBadRequest, "ids is required for batch delete")
		return
	}
	type result struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		OK    bool   `json:"ok"`
		Error string `json:"error,omitempty"`
	}
	results := []result{}
	if body.Action == "delete" {
		containers, listErr := s.Docker.ListContainers(r.Context(), map[string]string{"fp.managed-by": "veltab"})
		// Requested order; unknown/inaccessible and still-running
		// profiles are reported per item and do not block the rest.
		for _, target := range body.IDs {
			p := s.Store.ProfileByIDOrName(target)
			if p == nil || !id.CanAccess(p.ID) {
				results = append(results, result{
					ID: target, Name: target, OK: false,
					Error: "Profile was not found.",
				})
				continue
			}
			res := result{ID: p.ID, Name: p.Name}
			var isRunning bool
			if listErr == nil {
				c, ok := containers["fp-"+p.ID]
				isRunning = ok && c.State.Running
			} else {
				isRunning = s.Profiles.Status(r.Context(), p).Running
			}
			if isRunning {
				res.Error = "Stop the profile before deleting it."
				results = append(results, res)
				continue
			}
			if err := s.Profiles.Delete(r.Context(), p, true); err != nil {
				res.Error = err.Error()
			} else {
				res.OK = true
				s.Audit.Record(id.Username, "profile_delete",
					map[string]any{"profile": p.Name})
			}
			results = append(results, res)
		}
		writeJSON(w, http.StatusOK, map[string]any{"results": results})
		return
	}
	for _, p := range s.Store.Profiles() {
		if !id.CanAccess(p.ID) {
			continue
		}
		if len(body.IDs) > 0 && !contains(body.IDs, p.ID) && !contains(body.IDs, p.Name) {
			continue
		}
		var err error
		switch body.Action {
		case "start":
			err = s.Profiles.Start(r.Context(), p)
		case "stop":
			err = s.Profiles.Stop(r.Context(), p)
		}
		res := result{ID: p.ID, Name: p.Name, OK: err == nil}
		if err != nil {
			res.Error = err.Error()
		}
		results = append(results, res)
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// parseSeedJSON parses a JSON seed value, requiring an integer in
// [1, 2^31). Zero is the "random seed" sentinel.
func parseSeedJSON(raw json.RawMessage) (int64, error) {
	var value float64
	if err := json.Unmarshal(raw, &value); err != nil {
		return 0, fmt.Errorf("seed must be an integer in [1, %d)", int64(profile.MaxSeed)+1)
	}
	if value != float64(int64(value)) {
		return 0, fmt.Errorf("seed must be an integer in [1, %d)", int64(profile.MaxSeed)+1)
	}
	seed := int64(value)
	if err := profile.ValidateSeed(seed, false); err != nil {
		return 0, err
	}
	return seed, nil
}

func (s *Server) handleCreateProfile(w http.ResponseWriter, r *http.Request, id auth.Identity) {
	if !id.CanOperate() {
		writeError(w, http.StatusForbidden, "viewer role is read-only")
		return
	}
	var body struct {
		Name              string          `json:"name"`
		DisplayName       string          `json:"displayName"`
		Timezone          string          `json:"timezone"`
		Language          string          `json:"lang"`
		LanguageV1        string          `json:"language"`
		Proxy             string          `json:"proxy"`
		ProxyURI          string          `json:"proxyUri"`
		CameraPassthrough bool            `json:"cameraPassthrough"`
		Platform          string          `json:"platform"`
		Engine            string          `json:"engine"`
		Tags              json.RawMessage `json:"tags"`
		StartURL          string          `json:"startUrl"`
		Seed              json.RawMessage `json:"seed"`
		FingerprintSeed   json.RawMessage `json:"fingerprintSeed"`
		Start             *bool           `json:"start"`
	}
	readJSON(r, &body)
	if body.Name == "" {
		body.Name = body.DisplayName
	}
	if body.Language == "" {
		body.Language = body.LanguageV1
	}
	if body.Proxy == "" {
		body.Proxy = body.ProxyURI
	}
	seedRaw := body.Seed
	if len(seedRaw) == 0 {
		seedRaw = body.FingerprintSeed
	}
	var seed int64
	if len(seedRaw) > 0 && string(seedRaw) != "null" {
		parsed, parseErr := parseSeedJSON(seedRaw)
		if parseErr != nil {
			writeError(w, http.StatusBadRequest, parseErr.Error())
			return
		}
		seed = parsed
	}
	var tags []string
	if json.Unmarshal(body.Tags, &tags) != nil {
		var tagString string
		if json.Unmarshal(body.Tags, &tagString) == nil {
			for _, t := range strings.Split(tagString, ",") {
				if t = strings.TrimSpace(t); t != "" {
					tags = append(tags, t)
				}
			}
		}
	}
	// /v1/profiles defaults to stopped (matching Veltab Cloud); /api/profiles
	// keeps its historical auto-start default unless start=false is passed.
	defaultStart := !strings.HasPrefix(r.URL.Path, "/v1/")
	start := defaultStart
	if body.Start != nil {
		start = *body.Start
	}
	p, err := s.Profiles.Create(r.Context(), profile.CreateSpec{
		Name: body.Name, Timezone: body.Timezone, Language: body.Language,
		Proxy: body.Proxy, CameraPassthrough: body.CameraPassthrough,
		Platform: body.Platform,
		Engine:   body.Engine,
		Tags:     tags, StartURL: body.StartURL,
		Seed: seed, Start: start,
	})
	if err != nil {
		if strings.Contains(err.Error(), "already exists") {
			writeErrorReason(w, http.StatusConflict, "ALREADY_EXISTS",
				"PROFILE_NAME_EXISTS", err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.Audit.Record(id.Username, "profile_create", map[string]any{"profile": p.Name})
	writeJSON(w, http.StatusCreated, map[string]any{
		"profile": s.Profiles.Status(r.Context(), p),
	})
}

// handleV1Profile maps Veltab Cloud's flat /v1/profiles/{id} and
// /v1/profiles/{id}:{verb} routes onto the OSS profile handlers so
// scripts can switch between self-hosted OSS and Cloud by changing
// BASE_URL and API_KEY.
func (s *Server) handleV1Profile(w http.ResponseWriter, r *http.Request, id auth.Identity, parts []string) {
	if profID, verb, hasColon := strings.Cut(parts[2], ":"); hasColon {
		if r.Method != http.MethodPost || profID == "" {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		switch verb {
		case "start", "stop", "lease", "clone", "calibrate", "selfcheck":
			s.handleProfile(w, r, id, []string{"api", "profiles", profID, verb})
		case "proxyCheck":
			s.handleProfile(w, r, id, []string{"api", "profiles", profID, "proxy-check"})
		case "takeoverUrl":
			var body struct {
				Mode string `json:"mode"`
			}
			readJSON(r, &body)
			cloned := r.Clone(r.Context())
			cloned.Method = http.MethodGet
			q := cloned.URL.Query()
			if body.Mode != "" {
				q.Set("mode", body.Mode)
			}
			cloned.URL.RawQuery = q.Encode()
			s.handleProfile(w, cloned, id, []string{"api", "profiles", profID, "takeover-url"})
		case "snapshot":
			s.handleProfile(w, r, id, []string{"api", "profiles", profID, "snapshots"})
		case "restore":
			var body struct {
				SnapshotID string `json:"snapshotId"`
				Snapshot   string `json:"snapshot"`
			}
			readJSON(r, &body)
			snapID := body.SnapshotID
			if snapID == "" {
				snapID = body.Snapshot
			}
			if idx := strings.LastIndex(snapID, "/"); idx >= 0 {
				snapID = snapID[idx+1:]
			}
			if snapID == "" {
				writeError(w, http.StatusBadRequest, "snapshotId is required")
				return
			}
			s.handleProfile(w, r, id, []string{"api", "profiles", profID, "snapshots", snapID, "restore"})
		default:
			writeError(w, http.StatusNotFound, "not found")
		}
		return
	}
	mapped := append([]string{"api"}, parts[1:]...)
	s.handleProfile(w, r, id, mapped)
}

var _ = url.URL{}
var _ = cdp.ListPages
