package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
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
	if !readOnly && !id.CanOperate() {
		writeError(w, http.StatusForbidden, "viewer role is read-only")
		return
	}
	ctx := r.Context()
	status := func() {
		writeJSON(w, http.StatusOK, map[string]any{
			"profile": s.Profiles.Status(ctx, p),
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
		_ = s.Profiles.Stop(ctx, p)
		status()
	case r.Method == http.MethodPost && action == "lease":
		var body struct {
			Action string `json:"action"`
			Force  bool   `json:"force"`
		}
		readJSON(r, &body)
		s.Audit.Record(id.Username, "lease:"+body.Action, map[string]any{"profile": p.Name})
		switch body.Action {
		case "acquire":
			if holder, ok := s.Lease.TryAcquire(p.ID, id.Username, body.Force && id.Role == "admin"); !ok {
				writeError(w, http.StatusConflict, "profile is currently controlled by "+holder)
				return
			}
		case "heartbeat":
			s.Lease.Heartbeat(p.ID, id.Username)
		case "release":
			s.Lease.Release(p.ID, id.Username, id.Role == "admin")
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
			DeleteData bool `json:"deleteData"`
		}
		readJSON(r, &body)
		_ = s.Profiles.Delete(ctx, p, body.DeleteData)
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
		wsPath := url.QueryEscape("takeover/" + p.ID + "/websockify?mode=" + mode)
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":       mode,
			"controller": s.Lease.State(p.ID).Controller,
			"url": fmt.Sprintf(
				"/takeover/%s/vnc.html?autoconnect=true&resize=remote&viewOnly=%v&path=%s&password=%s",
				p.ID, mode == "watch", wsPath, url.QueryEscape(p.VNCPassword)),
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
	case action == "extensions":
		s.handleExtensions(w, r, id, p, parts)
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

func (s *Server) handlePatchProfile(w http.ResponseWriter, r *http.Request, p *store.Profile) {
	var body map[string]json.RawMessage
	readJSON(r, &body)
	// Accept Cloud v1 field aliases alongside OSS field names.
	if _, ok := body["lang"]; !ok {
		if raw, exists := body["language"]; exists {
			body["lang"] = raw
		}
	}
	if _, ok := body["proxy"]; !ok {
		if raw, exists := body["proxyUri"]; exists {
			body["proxy"] = raw
		}
	}
	if raw, ok := body["proxy"]; ok {
		var proxy string
		if json.Unmarshal(raw, &proxy) == nil && strings.TrimSpace(proxy) != "" {
			if _, err := geo.ValidateProxyURI(r.Context(), proxy, s.Cfg.AllowPrivateProxy); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
	}
	changed := false
	updated, err := s.Store.UpdateProfile(p.ID, func(cur *store.Profile) error {
		for _, key := range []string{"timezone", "lang", "proxy", "startUrl"} {
			raw, ok := body[key]
			if !ok {
				continue
			}
			var value string
			if json.Unmarshal(raw, &value) != nil {
				continue
			}
			switch key {
			case "timezone":
				if value != cur.Timezone {
					cur.Timezone, changed = value, true
				}
			case "lang":
				if value != cur.Language {
					cur.Language, changed = value, true
				}
			case "proxy":
				value = strings.TrimSpace(value)
				if value != cur.Proxy {
					cur.Proxy, changed = value, true
				}
			case "startUrl":
				if value != cur.StartURL {
					cur.StartURL, changed = value, true
				}
			}
		}
		if raw, ok := body["tags"]; ok {
			var tags []string
			if json.Unmarshal(raw, &tags) == nil {
				cur.Tags = tags
			}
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
	if changed {
		info, _ := s.Docker.Inspect(r.Context(), "fp-"+p.ID)
		wasRunning := info != nil && info.State.Running
		_ = s.Docker.Remove(r.Context(), "fp-"+p.ID)
		if wasRunning {
			_ = s.Profiles.Start(r.Context(), p)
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
	session, err := cdp.DialPage(ctx, ip, "")
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	defer session.Close()
	value, err := session.Evaluate(ctx, `(() => {
		const canvas = document.createElement('canvas');
		const gl = canvas.getContext('webgl');
		const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
		return {
			tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
			lang: navigator.language, langs: navigator.languages,
			webdriver: navigator.webdriver, platform: navigator.platform,
			cores: navigator.hardwareConcurrency,
			screen: screen.width + 'x' + screen.height,
			webgl: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
			plugins: navigator.plugins.length,
		};
	})()`)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	info, _ := value.(map[string]any)
	type check struct {
		Name   string `json:"name"`
		Status string `json:"status"`
		Detail string `json:"detail"`
	}
	var checks []check
	add := func(name string, ok *bool, detail string) {
		status := "warn"
		if ok != nil && *ok {
			status = "pass"
		} else if ok != nil {
			status = "fail"
		}
		checks = append(checks, check{name, status, detail})
	}
	boolPtr := func(b bool) *bool { return &b }
	str := func(key string) string {
		v, _ := info[key].(string)
		return v
	}
	add("timezone", boolPtr(str("tz") == p.Timezone),
		fmt.Sprintf("browser %s / profile %s", str("tz"), p.Timezone))
	add("language", boolPtr(str("lang") == p.Language),
		fmt.Sprintf("browser %s / profile %s", str("lang"), p.Language))
	webdriver, _ := info["webdriver"].(bool)
	add("webdriver", boolPtr(!webdriver), fmt.Sprint(info["webdriver"]))
	add("platform", boolPtr(strings.Contains(str("platform"), "Win")), str("platform"))
	webgl := str("webgl")
	add("webgl", boolPtr(webgl != "" && !strings.Contains(webgl, "SwiftShader")), webgl)
	add("screen", boolPtr(true), str("screen"))
	cores, _ := info["cores"].(float64)
	add("cores", boolPtr(cores >= 2), fmt.Sprint(info["cores"]))
	plugins, _ := info["plugins"].(float64)
	add("plugins", boolPtr(plugins > 0), fmt.Sprint(info["plugins"]))
	if detected, err := s.Geo.Detect(ctx, p.Proxy, true); err == nil {
		add("exit-ip", boolPtr(detected.IP != ""),
			fmt.Sprintf("%s %s %s -> %s", detected.IP, detected.City, detected.Country, detected.Timezone))
		add("tz-vs-exit", boolPtr(detected.Timezone == p.Timezone),
			fmt.Sprintf("exit %s / profile %s", detected.Timezone, p.Timezone))
	} else {
		add("exit-ip", nil, err.Error())
	}
	writeJSON(w, http.StatusOK, map[string]any{"checks": checks, "info": info})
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
		name := sanitizeName(r.URL.Query().Get("name"))
		data, err := io.ReadAll(io.LimitReader(r.Body, 100<<20))
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := s.Profiles.InstallExtension(ctx, p, name, data); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.Audit.Record(id.Username, "extension_install",
			map[string]any{"profile": p.Name, "name": name})
		writeJSON(w, http.StatusCreated, map[string]any{
			"ok": true, "extensions": p.Extensions,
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

func sanitizeName(name string) string {
	if name == "" {
		name = "extension"
	}
	var b strings.Builder
	for _, r := range name {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' ||
			r >= '0' && r <= '9' || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteRune('-')
		}
	}
	return b.String()
}

// --- proxies ---

func (s *Server) handleTakeoverProxy(w http.ResponseWriter, r *http.Request, id auth.Identity, parts []string) {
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
	if isWebSocketUpgrade(r) {
		watch := r.URL.Query().Get("mode") == "watch" || !id.CanOperate()
		port := 6080
		if watch {
			port = 6081
		} else {
			if holder, ok := s.Lease.TryAcquire(p.ID, id.Username, false); !ok {
				writeError(w, http.StatusConflict, "profile is currently controlled by "+holder)
				return
			}
		}
		s.Lease.ViewerJoined(p.ID)
		defer s.Lease.ViewerLeft(p.ID)
		s.proxyUpgrade(w, r, ip, port, "/"+strings.Join(parts[2:], "/"), "")
		return
	}
	rest := "/" + strings.Join(parts[2:], "/")
	if rest == "/" {
		rest = "/vnc.html"
	}
	target := &url.URL{Scheme: "http", Host: net.JoinHostPort(ip, "6080")}
	proxy := httputil.NewSingleHostReverseProxy(target)
	original := proxy.Director
	proxy.Director = func(req *http.Request) {
		original(req)
		req.URL.Path = rest
		req.URL.RawQuery = r.URL.RawQuery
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
			if isHTTPS(r) {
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
			s.mu.Unlock()
		}()
	}
	// Replay request line + non-sensitive headers to upstream.
	var head strings.Builder
	fmt.Fprintf(&head, "%s %s HTTP/1.1\r\n", r.Method, path)
	fmt.Fprintf(&head, "Host: %s:%d\r\n", ip, port)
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
