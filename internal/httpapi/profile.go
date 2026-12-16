package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"github.com/veltab/veltab/internal/auth"
	"github.com/veltab/veltab/internal/cdp"
	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

func (s *Server) handleProfile(w http.ResponseWriter, r *http.Request, id auth.Identity, parts []string) {
	p := s.Store.ProfileByIDOrName(parts[2])
	if p == nil || !id.CanAccess(p.ID) {
		writeError(w, http.StatusNotFound, "profile not found")
		return
	}
	action := ""
	if len(parts) > 3 {
		action = parts[3]
	}
	readOnly := r.Method == http.MethodGet &&
		(action == "" || action == "screenshot" || action == "logs" || action == "takeover-url" ||
			action == "snapshots" || action == "disk" || action == "extensions")
	// Lease "watch" and "status" requests mutate nothing: "watch"
	// only registers the caller's own presence as a watcher, and
	// "status" is the control plane's read of the current lease
	// state. Read-only identities may send both (parity with
	// Cloud, where watching is open to viewers). Peek at the
	// action and restore the body for the handler below.
	leaseRead := false
	if r.Method == http.MethodPost && action == "lease" && r.Body != nil {
		raw, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err == nil {
			var peek struct {
				Action string `json:"action"`
			}
			leaseRead = json.Unmarshal(raw, &peek) == nil &&
				(peek.Action == "watch" || peek.Action == "status")
			r.Body = io.NopCloser(strings.NewReader(string(raw)))
		}
	}
	if !readOnly && !id.CanOperate() && !leaseRead {
		writeError(w, http.StatusForbidden, "viewer role is read-only")
		return
	}
	ctx := r.Context()
	status := func() {
		st := s.Profiles.Status(ctx, p)
		// The lease manager does not know the caller; the HTTP
		// layer does. Stamp whether the active holder is this
		// caller themself so the console can tell "you're
		// controlling in another window" from "someone else is
		// controlling" without exposing holder ids to it.
		if st.LeaseHolder != "" {
			self := st.LeaseHolder == id.Username
			st.LeaseHeldBySelf = &self
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"profile": st,
		})
	}

	switch {
	case r.Method == http.MethodGet && action == "":
		status()
	case r.Method == http.MethodPost && action == "start":
		if err := s.Profiles.Start(ctx, p); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		status()
	case r.Method == http.MethodPost && action == "stop":
		if err := s.Profiles.Stop(ctx, p); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		status()
	case r.Method == http.MethodPost && action == "lease":
		var body struct {
			Action string `json:"action"`
			Force  bool   `json:"force"`
			// WatcherID distinguishes player instances (windows/
			// tabs) of the same user for the "watch" action, so
			// each open player counts as its own watcher.
			WatcherID string `json:"watcherId"`
		}
		readJSON(r, &body)
		switch body.Action {
		case "acquire", "heartbeat", "release", "watch", "status":
		default:
			writeError(w, http.StatusBadRequest,
				"lease action must be acquire, heartbeat, release, watch, or status")
			return
		}
		// Watch heartbeats arrive every minute per open player; they
		// are presence, not an auditable action. Status reads are
		// the control plane polling lease state; also not auditable.
		if body.Action != "watch" && body.Action != "status" {
			s.Audit.Record(id.Username, "lease:"+body.Action, map[string]any{"profile": p.Name})
		}
		switch body.Action {
		case "status":
			// No-op read: fall through to the status response so
			// the control plane can render the takeover card
			// (controller, holder, expiry, viewers).
		case "acquire":
			if holder, ok := s.Lease.TryAcquire(p.ID, id.Username, body.Force && id.Role == "admin"); !ok {
				writeError(w, http.StatusConflict, "profile is currently controlled by "+holder)
				return
			}
		case "heartbeat":
			s.Lease.Heartbeat(p.ID, id.Username)
		case "release":
			s.Lease.Release(p.ID, id.Username, id.Role == "admin")
		case "watch":
			watcher := id.Username
			if validWatcherID(body.WatcherID) {
				watcher = id.Username + "#" + body.WatcherID
			}
			s.Lease.Watch(p.ID, watcher)
		}
		status()
	case r.Method == http.MethodPost && action == "clone":
		var body struct {
			Name  string `json:"name"`
			Start bool   `json:"start"`
		}
		readJSON(r, &body)
		name := body.Name
		if name == "" {
			name = p.Name + "-copy"
		}
		clone, err := s.Profiles.Clone(ctx, p, name)
		if err != nil {
			if strings.Contains(err.Error(), "already exists") {
				writeErrorReason(w, http.StatusConflict, "ALREADY_EXISTS",
					"PROFILE_NAME_EXISTS", err.Error())
				return
			}
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		if body.Start {
			_ = s.Profiles.Start(ctx, clone)
		}
		s.Audit.Record(id.Username, "profile_clone", map[string]any{"profile": clone.Name})
		writeJSON(w, http.StatusCreated, map[string]any{
			"profile": s.Profiles.Status(ctx, clone),
		})
	case r.Method == http.MethodPost && action == "calibrate":
		detected, changed, err := s.Profiles.Calibrate(ctx, p)
		if err != nil {
			writeError(w, http.StatusBadGateway, "geo detection failed: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"profile": s.Profiles.Status(ctx, p), "geo": detected, "changed": changed,
		})
	case r.Method == http.MethodPatch && action == "":
		s.handlePatchProfile(w, r, p)
	case r.Method == http.MethodDelete && action == "":
		var body struct {
			DeleteData *bool `json:"deleteData"`
		}
		readJSON(r, &body)
		// Deleting a profile deletes its data by default; pass
		// deleteData=false explicitly to keep the volume.
		deleteData := body.DeleteData == nil || *body.DeleteData
		if err := s.Profiles.Delete(ctx, p, deleteData); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.Audit.Record(id.Username, "profile_delete", map[string]any{"profile": p.Name})
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case r.Method == http.MethodGet && action == "logs":
		logs, err := s.Docker.Logs(ctx, "fp-"+p.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"logs": logs})
	case r.Method == http.MethodGet && action == "screenshot":
		img, err := s.screenshot(ctx, p)
		if err != nil {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(img)
	case r.Method == http.MethodGet && action == "takeover-url":
		mode := r.URL.Query().Get("mode")
		if mode != "" && mode != "watch" && mode != "control" {
			writeError(w, http.StatusBadRequest, "mode must be watch or control")
			return
		}
		// Parity with Veltab Cloud: no takeover URL for a stopped
		// browser (it would open a dead KasmVNC page).
		if !s.Profiles.Status(ctx, p).Running {
			writeErrorReason(w, http.StatusPreconditionFailed,
				"FAILED_PRECONDITION", "PROFILE_NOT_RUNNING",
				"Start the profile first.")
			return
		}
		if mode == "" {
			if s.Lease.State(p.ID).Controller == "automation" {
				mode = "watch"
			} else {
				mode = "control"
			}
		}
		if !id.CanOperate() {
			mode = "watch"
		}
		if mode == "control" {
			if holder, ok := s.Lease.TryAcquire(p.ID, id.Username, false); !ok {
				writeError(w, http.StatusConflict, "profile is currently controlled by "+holder)
				return
			}
		}
		pageURL, wsURL := s.takeoverURLs(r, p, id.Username, mode)
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":       mode,
			"controller": s.Lease.State(p.ID).Controller,
			"url":        pageURL,
			"wsUrl":      wsURL,
			// Server-side KasmVNC quality cap in force for this
			// profile's container, and whether the clear tier is
			// entitled (the shared player locks its clear option
			// otherwise). Optional/back-compatible: older clients
			// ignore both fields.
			"qualityTier":          s.Cfg.QualityTier,
			"clearQualityEntitled": s.Cfg.QualityTier == "clear",
		})
	case action == "snapshots":
		s.handleSnapshots(w, r, id, p, parts)
	case r.Method == http.MethodPost && action == "selfcheck":
		s.handleSelfCheck(w, r, p)
	case r.Method == http.MethodPost && action == "proxy-check":
		started := time.Now()
		detected, err := s.Geo.Detect(ctx, p.Proxy, true)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok": false, "latencyMs": time.Since(started).Milliseconds(),
				"error": err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "latencyMs": time.Since(started).Milliseconds(),
			"geo": detected,
		})
	case r.Method == http.MethodGet && action == "disk":
		if _, err := s.Profiles.EnsureContainer(ctx, p); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		out, _ := s.Docker.Exec(ctx, "fp-"+p.ID, []string{"sh", "-c",
			"du -sm /data 2>/dev/null | cut -f1; du -sm /data/Default/Cache /data/Default/Code\\ Cache /data/GrShaderCache 2>/dev/null | awk '{s+=$1} END {print s+0}'"})
		lines := strings.Split(strings.TrimSpace(out), "\n")
		total, cache := 0, 0
		if len(lines) > 0 {
			fmt.Sscanf(lines[0], "%d", &total)
		}
		if len(lines) > 1 {
			fmt.Sscanf(lines[1], "%d", &cache)
		}
		writeJSON(w, http.StatusOK, map[string]any{"totalMb": total, "cacheMb": cache})
	case r.Method == http.MethodPost && action == "clean-cache":
		if _, err := s.Profiles.EnsureContainer(ctx, p); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		_, _ = s.Docker.Exec(ctx, "fp-"+p.ID, []string{"sh", "-c",
			"rm -rf /data/Default/Cache /data/Default/Code\\ Cache /data/GrShaderCache /data/ShaderCache /data/Default/GPUCache"})
		s.Audit.Record(id.Username, "clean_cache", map[string]any{"profile": p.Name})
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case action == "data-tar":
		// Single-profile data export/import for cross-backend
		// migration (Cloud Containers <-> node). Admin only: the
		// tar carries the full browser profile (cookies included),
		// unlike the whole-node /api/backup it is scoped to one
		// profile so shared nodes never leak other tenants' data.
		if id.Role != "admin" {
			writeError(w, http.StatusForbidden, "admin only")
			return
		}
		switch r.Method {
		case http.MethodGet:
			stream, err := s.Docker.ArchiveGetStream(ctx, "fp-"+p.ID, "/data")
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			defer stream.Close()
			w.Header().Set("Content-Type", "application/x-tar")
			n, _ := io.Copy(w, stream)
			s.Audit.Record(id.Username, "profile_data_export",
				map[string]any{"profile": p.Name, "bytes": n})
		case http.MethodPut:
			const maxDataTarBytes = 2 << 30
			data, err := io.ReadAll(io.LimitReader(r.Body, maxDataTarBytes+1))
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			if int64(len(data)) > maxDataTarBytes {
				writeError(w, http.StatusRequestEntityTooLarge, "data tar exceeds 2 GiB limit")
				return
			}
			if len(data) == 0 {
				writeError(w, http.StatusBadRequest, "empty data tar")
				return
			}
			if err := s.Profiles.PutDataTar(ctx, p, data); err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			s.Audit.Record(id.Username, "profile_data_import",
				map[string]any{"profile": p.Name, "bytes": len(data)})
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		default:
			writeError(w, http.StatusNotFound, "not found")
		}
	case action == "extensions":
		s.handleExtensions(w, r, id, p, parts)
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

// takeoverURL builds a KasmVNC client URL carrying a signed,
// expiring, profile- and mode-scoped token instead of any Kasm
// password. The token gates both the page and the websocket
// connection (see identity and handleTakeoverProxy).
func (s *Server) takeoverURL(p *store.Profile, username, mode string) string {
	pageURL, _ := s.takeoverURLs(nil, p, username, mode)
	return pageURL
}

// kasmPort is the single KasmVNC port inside the browser
// container: HTTP for the web client and its WebSocket share it.
const kasmPort = 6901

// cameraPort is the camera-passthrough receiver port inside the
// browser container (veltab-camera, WebSocket path /camera). It
// exists only in containers started with CAMERA_PASSTHROUGH=1.
const cameraPort = 6902

// handleCameraProxy is the agent-side camera ingestion endpoint:
// GET /camera/{profileId} as a WebSocket. The caller (the console
// player) sends one binary message per frame, each a complete
// JPEG (<=480p); the gateway relays the raw upgrade to the
// in-container receiver, which decodes JPEG -> I420 into the Y4M
// slot Chromium reads as its fake camera (docs/adr/0013).
// Frames are refused unless the profile has cameraPassthrough
// enabled and is running — a stopped or unconfigured profile has
// no receiver and no fake camera device.
func (s *Server) handleCameraProxy(w http.ResponseWriter, r *http.Request, id auth.Identity, profileKey string) {
	if !id.CanOperate() {
		writeError(w, http.StatusForbidden, "viewer role cannot feed a camera")
		return
	}
	p := s.Store.ProfileByIDOrName(profileKey)
	if p == nil || !id.CanAccess(p.ID) {
		writeError(w, http.StatusNotFound, "profile not found")
		return
	}
	if !p.CameraPassthrough {
		writeErrorReason(w, http.StatusPreconditionFailed,
			"FAILED_PRECONDITION", "CAMERA_PASSTHROUGH_DISABLED",
			"Enable cameraPassthrough on the profile first.")
		return
	}
	if !isWebSocketUpgrade(r) {
		writeError(w, http.StatusBadRequest, "camera ingestion requires a WebSocket upgrade")
		return
	}
	s.Lease.Touch(p.ID)
	ip := s.Profiles.RunningIP(r.Context(), p)
	if ip == "" {
		writeError(w, http.StatusConflict, "profile not running")
		return
	}
	s.proxyUpgrade(w, r, ip, cameraPort, "/camera", "")
}

// kasmBasicAuth returns the Authorization header value the gateway
// injects when proxying to KasmVNC for the given mode. Watch uses
// the read-only Kasm user, so the server itself drops input; the
// passwords never leave the gateway/container pair.
// validWatcherID reports whether a client-supplied watcher id
// is safe to use as a watcher-registry key suffix: short, and
// only characters that cannot collide with the username#id join.
func validWatcherID(watcherID string) bool {
	if len(watcherID) < 8 || len(watcherID) > 64 {
		return false
	}
	for _, c := range watcherID {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func kasmBasicAuth(p *store.Profile, watch bool) string {
	user, password := auth.KasmControlUser, p.VNCPassword
	if watch {
		user, password = auth.KasmWatchUser, auth.KasmWatchPassword(p.VNCPassword)
	}
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+password))
}

// takeoverURLs builds the KasmVNC client page URL and the direct
// WebSocket URL for the embedded player, sharing one signed,
// expiring, profile- and mode-scoped token. wsUrl is absolute
// (ws/wss derived from the request) and points straight at the
// KasmVNC websocket endpoint with the mode and token as query
// params; no Kasm password exists anywhere in either URL (the
// gateway injects Basic Auth when proxying, the token is the only
// credential the browser ever carries).
func (s *Server) takeoverURLs(r *http.Request, p *store.Profile, username, mode string) (pageURL, wsURL string) {
	token := s.Auth.MakeTakeoverToken(p.ID, username, mode, 10*time.Minute)
	wsPath := url.QueryEscape("takeover/" + p.ID + "/websockify?mode=" + mode +
		"&token=" + token)
	pageURL = fmt.Sprintf(
		"/takeover/%s/vnc.html?autoconnect=true&resize=scale&view_only=%v&path=%s&token=%s",
		p.ID, mode == "watch", wsPath, url.QueryEscape(token))
	if r != nil && r.Host != "" {
		scheme := "ws"
		if s.isHTTPS(r) {
			scheme = "wss"
		}
		wsURL = fmt.Sprintf("%s://%s/takeover/%s/websockify?mode=%s&token=%s",
			scheme, r.Host, p.ID, mode, url.QueryEscape(token))
	}
	return pageURL, wsURL
}

func (s *Server) handlePatchProfile(w http.ResponseWriter, r *http.Request, p *store.Profile) {
	var body map[string]json.RawMessage
	if err := readJSONLimit(r, &body, 1<<20); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// Accept Cloud v1 field aliases alongside OSS field names.
	for alias, canonical := range map[string]string{
		"language":    "lang",
		"proxyUri":    "proxy",
		"displayName": "name",
	} {
		if _, ok := body[canonical]; !ok {
			if raw, exists := body[alias]; exists {
				body[canonical] = raw
			}
		}
	}
	stringField := func(key string) (string, bool, error) {
		raw, ok := body[key]
		if !ok {
			return "", false, nil
		}
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			return "", true, fmt.Errorf("%s must be a string", key)
		}
		return value, true, nil
	}

	// Collect and validate every field before mutating anything.
	var (
		name, timezone, language, proxy, startURL, platform *string
		tags                                                []string
		tagsSet                                             bool
	)
	if value, ok, err := stringField("name"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	} else if ok {
		validated, err := profile.ValidateName(value)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if existing := s.Store.ProfileByIDOrName(validated); existing != nil && existing.ID != p.ID {
			writeErrorReason(w, http.StatusConflict, "ALREADY_EXISTS", "PROFILE_NAME_EXISTS", "profile name already exists")
			return
		}
		name = &validated
	}
	if value, ok, err := stringField("timezone"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	} else if ok {
		normalized, err := profile.NormalizeTimezone(value)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		timezone = &normalized
	}
	if value, ok, err := stringField("lang"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	} else if ok {
		normalized, err := profile.NormalizeLanguage(strings.TrimSpace(value))
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		language = &normalized
	}
	if value, ok, err := stringField("proxy"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	} else if ok {
		trimmed := strings.TrimSpace(value)
		if profile.IsMaskedProxy(trimmed) {
			writeError(w, http.StatusBadRequest,
				"proxy is masked; enter the full proxy URI or leave it unchanged")
			return
		}
		if trimmed != "" {
			if _, err := geo.ValidateProxyURI(r.Context(), trimmed, s.Cfg.AllowPrivateProxy); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		proxy = &trimmed
	}
	if value, ok, err := stringField("startUrl"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	} else if ok {
		validated, err := profile.ValidateStartURL(value)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		startURL = &validated
	}
	if value, ok, err := stringField("platform"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	} else if ok {
		trimmed := strings.TrimSpace(value)
		if err := profile.ValidatePlatform(trimmed); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		platform = &trimmed
	}
	if value, ok, err := stringField("engine"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	} else if ok {
		trimmed := strings.TrimSpace(value)
		if err := profile.ValidateEngine(trimmed); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if profile.EffectiveEngine(trimmed) != profile.EffectiveEngine(p.Engine) {
			writeError(w, http.StatusBadRequest,
				"engine is fixed at creation; recreate the profile to change engine")
			return
		}
	}
	var cameraPassthrough *bool
	if raw, ok := body["cameraPassthrough"]; ok {
		var value bool
		if err := json.Unmarshal(raw, &value); err != nil {
			writeError(w, http.StatusBadRequest, "cameraPassthrough must be a boolean")
			return
		}
		cameraPassthrough = &value
	}
	if raw, ok := body["tags"]; ok {
		var list []string
		if json.Unmarshal(raw, &list) != nil {
			var tagString string
			if json.Unmarshal(raw, &tagString) != nil {
				writeError(w, http.StatusBadRequest, "tags must be an array of strings")
				return
			}
			for _, t := range strings.Split(tagString, ",") {
				list = append(list, t)
			}
		}
		normalized, err := profile.NormalizeTags(list)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		tags, tagsSet = normalized, true
	}

	// "auto" timezone/language resolve from the exit IP (through
	// the new proxy when one is being set), like at creation.
	if (timezone != nil && *timezone == "auto") || (language != nil && *language == "auto") {
		detectProxy := p.Proxy
		if proxy != nil {
			detectProxy = *proxy
		}
		detected, err := s.Geo.Detect(r.Context(), detectProxy, false)
		if err != nil {
			writeError(w, http.StatusBadGateway, "geo detection failed: "+err.Error())
			return
		}
		if timezone != nil && *timezone == "auto" {
			if detected.Timezone != "" {
				if normalized, err := profile.NormalizeTimezone(detected.Timezone); err == nil {
					*timezone = normalized
				} else {
					*timezone = detected.Timezone
				}
			} else {
				*timezone = p.Timezone
			}
		}
		if language != nil && *language == "auto" {
			if detected.Language != "" {
				if normalized, err := profile.NormalizeLanguage(detected.Language); err == nil {
					*language = normalized
				} else {
					*language = detected.Language
				}
			} else {
				*language = p.Language
			}
		}
	}

	envChanged := false
	updated, err := s.Store.UpdateProfile(p.ID, func(cur *store.Profile) error {
		if name != nil {
			cur.Name = *name
		}
		if timezone != nil && *timezone != cur.Timezone {
			cur.Timezone, envChanged = *timezone, true
		}
		if language != nil && *language != cur.Language {
			cur.Language, envChanged = *language, true
		}
		if proxy != nil && *proxy != cur.Proxy {
			cur.Proxy, envChanged = *proxy, true
		}
		if startURL != nil && *startURL != cur.StartURL {
			cur.StartURL, envChanged = *startURL, true
		}
		if cameraPassthrough != nil && *cameraPassthrough != cur.CameraPassthrough {
			// Delivered to the entrypoint as CAMERA_PASSTHROUGH,
			// so toggling it recreates the container below, like
			// proxy/timezone changes.
			cur.CameraPassthrough, envChanged = *cameraPassthrough, true
		}
		if platform != nil && *platform != cur.Platform {
			// Delivered to the entrypoint as
			// FINGERPRINT_PLATFORM, so changing it recreates
			// the container below, like cameraPassthrough.
			cur.Platform, envChanged = *platform, true
		}
		if tagsSet {
			cur.Tags = tags
		}
		return nil
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if updated == nil {
		writeError(w, http.StatusNotFound, "profile not found")
		return
	}
	p = updated
	if envChanged {
		info, _ := s.Docker.Inspect(r.Context(), "fp-"+p.ID)
		wasRunning := info != nil && info.State.Running
		_ = s.Docker.Remove(r.Context(), "fp-"+p.ID)
		if wasRunning {
			if err := s.Profiles.Start(r.Context(), p); err != nil {
				writeError(w, http.StatusInternalServerError,
					"settings saved but restart failed: "+err.Error())
				return
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"profile": s.Profiles.Status(r.Context(), p),
	})
}

func (s *Server) screenshot(ctx context.Context, p *store.Profile) ([]byte, error) {
	ip := s.Profiles.RunningIP(ctx, p)
	if ip == "" {
		return nil, fmt.Errorf("profile not running")
	}
	session, err := cdp.DialPage(ctx, ip, "")
	if err != nil {
		return nil, err
	}
	defer session.Close()
	return session.Screenshot(ctx)
}

func (s *Server) handleSnapshots(w http.ResponseWriter, r *http.Request, id auth.Identity, p *store.Profile, parts []string) {
	ctx := r.Context()
	switch {
	case r.Method == http.MethodGet:
		snapshots := s.Profiles.Snapshots(p.ID)
		if snapshots == nil {
			snapshots = []profile.Snapshot{}
		}
		writeJSON(w, http.StatusOK, map[string]any{"snapshots": snapshots})
	case r.Method == http.MethodPost && len(parts) == 4:
		var body struct {
			Label string `json:"label"`
		}
		readJSON(r, &body)
		name, err := s.Profiles.CreateSnapshot(ctx, p, body.Label)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.Audit.Record(id.Username, "snapshot_create",
			map[string]any{"profile": p.Name, "name": name})
		writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "name": name})
	case r.Method == http.MethodPost && len(parts) == 6 && parts[5] == "restore":
		name, _ := url.PathUnescape(parts[4])
		if err := s.Profiles.RestoreSnapshot(ctx, p, name); err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		s.Audit.Record(id.Username, "snapshot_restore",
			map[string]any{"profile": p.Name, "name": name})
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "profile": s.Profiles.Status(ctx, p),
		})
	case r.Method == http.MethodDelete && len(parts) == 5:
		name, _ := url.PathUnescape(parts[4])
		s.Profiles.DeleteSnapshot(p.ID, name)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

func (s *Server) handleSelfCheck(w http.ResponseWriter, r *http.Request, p *store.Profile) {
	ctx := r.Context()
	ip := s.Profiles.RunningIP(ctx, p)
	if ip == "" {
		writeError(w, http.StatusConflict, "profile not running")
		return
	}
	respond := func(info map[string]any, pageErr error) {
		detected, probeErr := s.Geo.Detect(ctx, p.Proxy, true)
		var detectedPtr *geo.Result
		if probeErr == nil {
			detectedPtr = &detected
		}
		checks := buildSelfChecks(info, p, detectedPtr, probeErr, pageErr)
		writeJSON(w, http.StatusOK, map[string]any{"checks": checks, "info": info})
	}
	release := func(session *cdp.Session, cleanup func()) {
		if session != nil {
			session.Close()
		}
		if cleanup != nil {
			cleanup()
		}
	}

	// Evaluate on a real http(s) page: on about:blank the persona
	// shim's content scripts never run, so plugins reads 0 and the
	// self-check false-fails. Prefer an existing web tab; otherwise
	// create a temporary probe page and close only what we created.
	ops := probeTargetOps{
		list:   func(ctx context.Context) ([]cdp.Page, error) { return cdp.ListPages(ctx, ip) },
		create: func(ctx context.Context, u string) (*cdp.Page, error) { return cdp.CreatePage(ctx, ip, u) },
		close:  func(ctx context.Context, id string) error { return cdp.ClosePage(ctx, ip, id) },
	}
	tabID, cleanup, resolveErr := resolveProbeTarget(ctx, ops, p)
	temporary := cleanup != nil

	var (
		session *cdp.Session
		pageErr error
	)
	if resolveErr != nil {
		pageErr = resolveErr
	} else {
		var dialErr error
		session, dialErr = cdp.DialPage(ctx, ip, tabID)
		switch {
		case dialErr != nil && temporary:
			pageErr = dialErr
		case dialErr != nil:
			// An existing user page failed to dial: keep the old 409.
			writeError(w, http.StatusConflict, dialErr.Error())
			return
		case temporary:
			pageErr = prepareProbePage(ctx, probePageOps{
				eval:     func(expr string) (any, error) { return session.Evaluate(ctx, expr) },
				navigate: func(u string) error { return session.Navigate(ctx, u) },
				reload:   func() error { return session.Reload(ctx) },
			}, probeURLFor(p), 10*time.Second, 250*time.Millisecond)
		}
	}
	if pageErr != nil {
		release(session, cleanup)
		respond(map[string]any{}, pageErr)
		return
	}

	value, err := session.Evaluate(ctx, `(() => {
		const canvas = document.createElement('canvas');
		const gl = canvas.getContext('webgl');
		const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
		const hashString = (s) => {
			let h = 2166136261;
			for (let i = 0; i < s.length; i++) {
				h ^= s.charCodeAt(i);
				h = Math.imul(h, 16777619) >>> 0;
			}
			return s.length + ':' + h.toString(16);
		};
		const contentCanvasHash = () => {
			const c = document.createElement('canvas');
			c.width = 256; c.height = 128;
			const ctx = c.getContext('2d');
			const grad = ctx.createLinearGradient(0, 0, 256, 128);
			grad.addColorStop(0, '#f00');
			grad.addColorStop(1, '#00f');
			ctx.fillStyle = grad;
			ctx.fillRect(0, 0, 256, 128);
			ctx.fillStyle = '#fff';
			ctx.font = '24px sans-serif';
			ctx.fillText('veltab-canvas', 12, 64);
			return hashString(c.toDataURL());
		};
		let canvasHash = null, canvasHash2 = null, canvasReadMs = null, audioSampleRate = null;
		try { canvasHash = contentCanvasHash(); } catch (e) { canvasHash = null; }
		try { canvasHash2 = contentCanvasHash(); } catch (e) { canvasHash2 = null; }
		try {
			const solid = document.createElement('canvas');
			solid.width = 64; solid.height = 64;
			const sctx = solid.getContext('2d');
			sctx.fillStyle = '#123456';
			sctx.fillRect(0, 0, 64, 64);
			const gradCanvas = document.createElement('canvas');
			gradCanvas.width = 256; gradCanvas.height = 256;
			const gctx = gradCanvas.getContext('2d');
			const grad = gctx.createLinearGradient(0, 0, 256, 256);
			grad.addColorStop(0, '#ffffff');
			grad.addColorStop(1, '#000000');
			gctx.fillStyle = grad;
			gctx.fillRect(0, 0, 256, 256);
			const t0 = performance.now();
			sctx.getImageData(0, 0, 64, 64);
			gctx.getImageData(0, 0, 256, 256);
			canvasReadMs = performance.now() - t0;
		} catch (e) { canvasReadMs = null; }
		try {
			const AC = window.AudioContext || window.webkitAudioContext;
			audioSampleRate = new AC().sampleRate;
		} catch (e) { audioSampleRate = null; }
		return {
			tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
			lang: navigator.language, langs: navigator.languages,
			webdriver: navigator.webdriver, platform: navigator.platform,
			cores: navigator.hardwareConcurrency,
			screen: screen.width + 'x' + screen.height,
			webgl: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
			plugins: navigator.plugins.length,
			canvasHash: canvasHash,
			canvasHash2: canvasHash2,
			canvasReadMs: canvasReadMs,
			audioSampleRate: audioSampleRate,
		};
	})()`)
	if err != nil {
		if temporary {
			release(session, cleanup)
			respond(map[string]any{}, err)
			return
		}
		// An existing user page failed to evaluate: keep the old 409.
		session.Close()
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	info, _ := value.(map[string]any)
	// Close the session before the temporary target so the CDP
	// connection is torn down while the page still exists.
	release(session, cleanup)
	respond(info, nil)
}

func (s *Server) handleExtensions(w http.ResponseWriter, r *http.Request, id auth.Identity, p *store.Profile, parts []string) {
	ctx := r.Context()
	switch {
	case r.Method == http.MethodGet:
		extensions := p.Extensions
		if extensions == nil {
			extensions = []string{}
		}
		writeJSON(w, http.StatusOK, map[string]any{"extensions": extensions})
	case r.Method == http.MethodPost:
		// The extension name is derived server-side from the
		// manifest; any client-supplied name is ignored.
		const maxExtBytes = 100 << 20
		data, err := io.ReadAll(io.LimitReader(r.Body, maxExtBytes+1))
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if int64(len(data)) > maxExtBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "extension zip exceeds 100 MiB limit")
			return
		}
		name, err := s.Profiles.InstallExtension(ctx, p, data)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.Audit.Record(id.Username, "extension_install",
			map[string]any{"profile": p.Name, "name": name})
		writeJSON(w, http.StatusCreated, map[string]any{
			"ok": true, "name": name, "extensions": p.Extensions,
			"note": "restart profile to load",
		})
	case r.Method == http.MethodDelete && len(parts) == 5:
		name, err := url.PathUnescape(parts[4])
		if err != nil || !profile.ValidExtensionName(name) {
			writeError(w, http.StatusBadRequest, "invalid extension name")
			return
		}
		if err := s.Profiles.RemoveExtension(ctx, p, name); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "extensions": p.Extensions,
		})
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

// --- proxies ---

func (s *Server) handleTakeoverProxy(w http.ResponseWriter, r *http.Request, id auth.Identity, parts []string) {
	p := s.Store.ProfileByIDOrName(parts[1])
	if p == nil || !id.CanAccess(p.ID) {
		writeError(w, http.StatusNotFound, "profile not found")
		return
	}
	mode := r.URL.Query().Get("mode")
	if mode != "" && mode != "watch" && mode != "control" {
		writeError(w, http.StatusBadRequest, "mode must be watch or control")
		return
	}
	// A scoped takeover token fixes the mode: a watch token can
	// never be escalated by asking for mode=control.
	if id.TakeoverMode != "" {
		if mode != "" && mode != id.TakeoverMode {
			writeError(w, http.StatusForbidden,
				"takeover token is scoped to "+id.TakeoverMode+" mode")
			return
		}
		mode = id.TakeoverMode
	}
	s.Lease.Touch(p.ID)
	ip := s.Profiles.RunningIP(r.Context(), p)
	if ip == "" {
		writeError(w, http.StatusConflict, "profile not running")
		return
	}
	watch := mode != "control" || !id.CanOperate()
	if isWebSocketUpgrade(r) {
		if !watch {
			if holder, ok := s.Lease.TryAcquire(p.ID, id.Username, false); !ok {
				writeError(w, http.StatusConflict, "profile is currently controlled by "+holder)
				return
			}
		}
		s.Lease.ViewerJoined(p.ID)
		defer s.Lease.ViewerLeft(p.ID)
		// One KasmVNC port for both modes; the mode split is the
		// injected Kasm user (read-only for watch), enforced by
		// the Kasm server itself.
		s.proxyUpgradeAuth(w, r, ip, kasmPort, "/"+strings.Join(parts[2:], "/"), "", kasmBasicAuth(p, watch))
		return
	}
	// Page/assets: when the URL carried a scoped token, hand it
	// back as a path-scoped cookie so the KasmVNC assets and the
	// websocket (which do not repeat the query) stay authorized
	// for exactly this profile until the token expires.
	if id.TakeoverMode != "" && r.URL.Query().Get("token") != "" {
		maxAge := int(time.Until(time.UnixMilli(id.TakeoverExpires)).Seconds())
		if maxAge > 0 {
			http.SetCookie(w, &http.Cookie{
				Name:     "fp_takeover",
				Value:    r.URL.Query().Get("token"),
				Path:     "/takeover/" + p.ID + "/",
				HttpOnly: true,
				Secure:   s.isHTTPS(r),
				SameSite: http.SameSiteStrictMode,
				MaxAge:   maxAge,
			})
		}
	}
	rest := "/" + strings.Join(parts[2:], "/")
	if rest == "/" {
		rest = "/vnc.html"
	}
	target := &url.URL{Scheme: "http", Host: net.JoinHostPort(ip, fmt.Sprint(kasmPort))}
	proxy := httputil.NewSingleHostReverseProxy(target)
	original := proxy.Director
	proxy.Director = func(req *http.Request) {
		original(req)
		req.URL.Path = rest
		// Never forward credentials or auth parameters into the
		// container; the only Authorization upstream is the Kasm
		// Basic Auth the gateway injects for this mode.
		query := r.URL.Query()
		query.Del("token")
		query.Del("password")
		query.Del("mode")
		req.URL.RawQuery = query.Encode()
		req.Header.Del("Cookie")
		// KasmVNC's HTTP layer rejects authenticated asset
		// requests whose Referer host does not match the Host it
		// sees (the container address after this rewrite): every
		// browser subresource request carries the console page's
		// Referer, so the client bundle came back 401 while the
		// page itself (exempt) and header-less probes passed.
		// The gateway is the auth boundary; drop the Referer.
		req.Header.Del("Referer")
		req.Header.Set("Authorization", kasmBasicAuth(p, watch))
	}
	if strings.HasSuffix(rest, "vnc.html") {
		proxy.ModifyResponse = func(resp *http.Response) error {
			body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
			if err != nil {
				return err
			}
			resp.Body.Close()
			title := html.EscapeString(p.Name) + " · Veltab"
			page := string(body)
			if i := strings.Index(page, "<title>"); i >= 0 {
				if j := strings.Index(page[i:], "</title>"); j >= 0 {
					page = page[:i] + "<title>" + title + page[i+j:]
				}
			} else {
				page = strings.Replace(page, "</head>", "<title>"+title+"</title></head>", 1)
			}
			resp.Body = io.NopCloser(strings.NewReader(page))
			resp.ContentLength = int64(len(page))
			resp.Header.Set("Content-Length", fmt.Sprint(len(page)))
			return nil
		}
	}
	proxy.ServeHTTP(w, r)
}

func (s *Server) handleCDPProxy(w http.ResponseWriter, r *http.Request, id auth.Identity, parts []string) {
	if !id.CanOperate() {
		writeError(w, http.StatusForbidden, "viewer role cannot use CDP")
		return
	}
	p := s.Store.ProfileByIDOrName(parts[1])
	if p == nil || !id.CanAccess(p.ID) {
		writeError(w, http.StatusNotFound, "profile not found")
		return
	}
	s.Lease.Touch(p.ID)
	ip := s.Profiles.RunningIP(r.Context(), p)
	if ip == "" {
		writeError(w, http.StatusConflict, "profile not running")
		return
	}
	if parts[2] == "json" {
		s.Lease.AutomationSeen(p.ID)
		endpoint := "version"
		if len(parts) > 3 {
			endpoint = strings.Join(parts[3:], "/")
		}
		cdpURL := "http://" + ip + ":9222/json/" + endpoint
		if r.URL.RawQuery != "" {
			cdpURL += "?" + r.URL.RawQuery
		}
		cdpCtx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(cdpCtx, r.Method, cdpURL, nil)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		var decoded any
		if json.Unmarshal(data, &decoded) == nil {
			wsScheme := "ws"
			if s.isHTTPS(r) {
				wsScheme = "wss"
			}
			cdpToken := s.Auth.MakeCDPToken(p.ID, id.Username, 15*time.Minute)
			rewrite := func(obj map[string]any) {
				if wsURL, ok := obj["webSocketDebuggerUrl"].(string); ok {
					idx := strings.LastIndex(wsURL, "/devtools/")
					if idx >= 0 {
						guid := wsURL[idx+len("/devtools/"):]
						obj["webSocketDebuggerUrl"] = fmt.Sprintf(
							"%s://%s/cdp/%s/ws/devtools/%s?token=%s",
							wsScheme, r.Host, p.ID, guid, url.QueryEscape(cdpToken))
					}
				}
			}
			switch v := decoded.(type) {
			case map[string]any:
				rewrite(v)
			case []any:
				for _, item := range v {
					if obj, ok := item.(map[string]any); ok {
						rewrite(obj)
					}
				}
			}
			writeJSON(w, http.StatusOK, decoded)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(data)
		return
	}
	if parts[2] == "ws" {
		if holder := s.Lease.HumanLease(p.ID); holder != "" {
			writeError(w, http.StatusConflict,
				"human ("+holder+") is controlling this profile")
			return
		}
		s.Lease.CDPJoined(p.ID)
		defer s.Lease.CDPLeft(p.ID)
		s.proxyUpgrade(w, r, ip, 9222, "/"+strings.Join(parts[3:], "/"), p.ID)
		return
	}
	writeError(w, http.StatusNotFound, "not found")
}

func isWebSocketUpgrade(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

// proxyUpgrade hijacks the connection and relays raw TCP to the
// container port, replaying the HTTP upgrade request.
func (s *Server) proxyUpgrade(w http.ResponseWriter, r *http.Request, ip string, port int, path, trackProfile string) {
	s.proxyUpgradeAuth(w, r, ip, port, path, trackProfile, "")
}

// proxyUpgradeAuth is proxyUpgrade with an Authorization header
// injected into the replayed request (KasmVNC Basic Auth; the
// client's own Authorization, if any, is sensitive and dropped).
func (s *Server) proxyUpgradeAuth(w http.ResponseWriter, r *http.Request, ip string, port int, path, trackProfile, authorization string) {
	for i := 0; i < len(path); i++ {
		if path[i] < 0x20 || path[i] == 0x7f {
			writeError(w, http.StatusBadRequest, "invalid proxy path")
			return
		}
	}
	upstream, err := net.DialTimeout("tcp",
		net.JoinHostPort(ip, fmt.Sprint(port)), 5*time.Second)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	defer upstream.Close()
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		writeError(w, http.StatusInternalServerError, "hijack unsupported")
		return
	}
	client, buffered, err := hijacker.Hijack()
	if err != nil {
		return
	}
	defer client.Close()
	if trackProfile != "" {
		s.mu.Lock()
		if s.cdpSockets[trackProfile] == nil {
			s.cdpSockets[trackProfile] = map[net.Conn]bool{}
		}
		s.cdpSockets[trackProfile][client] = true
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			delete(s.cdpSockets[trackProfile], client)
			if len(s.cdpSockets[trackProfile]) == 0 {
				delete(s.cdpSockets, trackProfile)
			}
			s.mu.Unlock()
		}()
	}
	// Replay request line + non-sensitive headers to upstream.
	var head strings.Builder
	fmt.Fprintf(&head, "%s %s HTTP/1.1\r\n", r.Method, path)
	fmt.Fprintf(&head, "Host: %s:%d\r\n", ip, port)
	if authorization != "" {
		fmt.Fprintf(&head, "Authorization: %s\r\n", authorization)
	}
	for key, values := range r.Header {
		if isSensitiveHeader(key) {
			continue
		}
		for _, value := range values {
			fmt.Fprintf(&head, "%s: %s\r\n", key, value)
		}
	}
	head.WriteString("\r\n")
	if _, err := upstream.Write([]byte(head.String())); err != nil {
		return
	}
	if buffered.Reader.Buffered() > 0 {
		pending, _ := buffered.Reader.Peek(buffered.Reader.Buffered())
		_, _ = upstream.Write(pending)
	}
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(upstream, client); done <- struct{}{} }()
	go func() { _, _ = io.Copy(client, upstream); done <- struct{}{} }()
	<-done
}

func isSensitiveHeader(key string) bool {
	lower := strings.ToLower(key)
	switch lower {
	case "host", "authorization", "cookie", "proxy-authorization":
		return true
	}
	return strings.HasPrefix(lower, "x-veltab-")
}
