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
	return mux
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

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": message})
}

func readJSON(r *http.Request, out any) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	_ = json.Unmarshal(body, out)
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
	// 4. Console session cookie.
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

func isHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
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
	key := clientIP(r, s.Cfg.TrustProxyHeaders) + ":" + body.Username
	now := time.Now()
	s.mu.Lock()
	// Prune stale buckets opportunistically to bound memory.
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
	}
	recent := s.loginFails[key][:0]
	for _, t := range s.loginFails[key] {
		if now.Sub(t) < time.Minute {
			recent = append(recent, t)
		}
	}
	if len(recent) == 0 {
		delete(s.loginFails, key)
	} else {
		s.loginFails[key] = recent
	}
	blocked := len(recent) >= 10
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
		Secure:   isHTTPS(r),
		SameSite: http.SameSiteStrictMode,
		MaxAge:   7 * 86400,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name: "fp_session", Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: isHTTPS(r), SameSite: http.SameSiteStrictMode,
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
		parts[0] == "takeover" || parts[0] == "cdp")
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
	case r.URL.Path == "/api/users":
		s.handleUsers(w, r, id)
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
	case r.URL.Path == "/api/profiles/batch":
		s.handleBatch(w, r, id)
	case (r.URL.Path == "/api/profiles" || r.URL.Path == "/v1/profiles") && r.Method == http.MethodGet:
		var out []profile.Status
		for _, p := range s.Store.Profiles() {
			if id.CanAccess(p.ID) {
				out = append(out, s.Profiles.Status(ctx, p))
			}
		}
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

func (s *Server) handleUsers(w http.ResponseWriter, r *http.Request, id auth.Identity) {
	if id.Role != "admin" {
		writeError(w, http.StatusForbidden, "admin only")
		return
	}
	switch r.Method {
	case http.MethodGet:
		type publicUser struct {
			Username string   `json:"username"`
			Role     string   `json:"role"`
			Profiles []string `json:"profiles"`
		}
		out := []publicUser{}
		for _, u := range s.Store.Users() {
			out = append(out, publicUser{u.Username, u.Role, u.Profiles})
		}
		writeJSON(w, http.StatusOK, map[string]any{"users": out})
	case http.MethodPost:
		var body struct {
			Username string   `json:"username"`
			Password string   `json:"password"`
			Role     string   `json:"role"`
			Profiles []string `json:"profiles"`
		}
		readJSON(r, &body)
		if body.Username == "" || body.Username == "admin" || len(body.Password) < 10 {
			writeError(w, http.StatusBadRequest, "username and password (>=10 chars) required")
			return
		}
		if s.Store.UserByName(body.Username) != nil {
			writeError(w, http.StatusConflict, "user exists")
			return
		}
		role := body.Role
		if role != "admin" && role != "operator" && role != "viewer" {
			role = "viewer"
		}
		profiles := body.Profiles
		if len(profiles) == 0 {
			profiles = []string{"*"}
		}
		hash, err := auth.HashPassword(body.Password)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		users := append(s.Store.Users(), &store.User{
			Username: body.Username, Role: role,
			PasswordHash: hash, Profiles: profiles,
		})
		if err := s.Store.SaveUsers(users); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.Audit.Record(id.Username, "user_create", map[string]any{"username": body.Username})
		writeJSON(w, http.StatusCreated, map[string]any{"ok": true})
	case http.MethodPatch:
		var body struct {
			Username string   `json:"username"`
			Password string   `json:"password"`
			Role     string   `json:"role"`
			Profiles []string `json:"profiles"`
		}
		readJSON(r, &body)
		var newHash string
		if body.Password != "" {
			if len(body.Password) < 10 {
				writeError(w, http.StatusBadRequest, "password must be at least 10 characters")
				return
			}
			var err error
			newHash, err = auth.HashPassword(body.Password)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
		}
		updated, err := s.Store.UpdateUser(body.Username, func(u *store.User) error {
			if body.Role == "admin" || body.Role == "operator" || body.Role == "viewer" {
				u.Role = body.Role
			}
			if body.Profiles != nil {
				u.Profiles = body.Profiles
			}
			if newHash != "" {
				u.PasswordHash = newHash
			}
			return nil
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if updated == nil {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		s.Audit.Record(id.Username, "user_update", map[string]any{"username": body.Username})
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case http.MethodDelete:
		var body struct {
			Username string `json:"username"`
		}
		readJSON(r, &body)
		var kept []*store.User
		for _, u := range s.Store.Users() {
			if u.Username != body.Username {
				kept = append(kept, u)
			}
		}
		_ = s.Store.SaveUsers(kept)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func (s *Server) handleEngineCheck(w http.ResponseWriter, r *http.Request) {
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
	var rel struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&rel)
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
	data, err := s.Profiles.Backup(r.Context(), password)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	filename := "veltab-backup-" + time.Now().UTC().Format("2006-01-02") + ".tar.gz"
	if password != "" {
		filename += ".enc"
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	_, _ = w.Write(data)
	s.Audit.Record(id.Username, "backup", map[string]any{"encrypted": password != ""})
}

func (s *Server) handleRestore(w http.ResponseWriter, r *http.Request, id auth.Identity) {
	if id.Role != "admin" {
		writeError(w, http.StatusForbidden, "admin only")
		return
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, 2<<30))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	restored, skipped, err := s.Profiles.Restore(r.Context(), data,
		r.Header.Get("x-backup-password"), r.URL.Query().Has("overwrite"))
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
	type result struct {
		Name  string `json:"name"`
		OK    bool   `json:"ok"`
		Error string `json:"error,omitempty"`
	}
	results := []result{}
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
		default:
			writeError(w, http.StatusBadRequest, "action must be start or stop")
			return
		}
		res := result{Name: p.Name, OK: err == nil}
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

func (s *Server) handleCreateProfile(w http.ResponseWriter, r *http.Request, id auth.Identity) {
	if !id.CanOperate() {
		writeError(w, http.StatusForbidden, "viewer role is read-only")
		return
	}
	var body struct {
		Name            string          `json:"name"`
		DisplayName     string          `json:"displayName"`
		Timezone        string          `json:"timezone"`
		Language        string          `json:"lang"`
		LanguageV1      string          `json:"language"`
		Proxy           string          `json:"proxy"`
		ProxyURI        string          `json:"proxyUri"`
		Tags            json.RawMessage `json:"tags"`
		StartURL        string          `json:"startUrl"`
		Seed            int64           `json:"seed"`
		FingerprintSeed int64           `json:"fingerprintSeed"`
		Start           *bool           `json:"start"`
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
	if body.Seed == 0 {
		body.Seed = body.FingerprintSeed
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
		Proxy: body.Proxy, Tags: tags, StartURL: body.StartURL,
		Seed: body.Seed, Start: start,
	})
	if err != nil {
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
