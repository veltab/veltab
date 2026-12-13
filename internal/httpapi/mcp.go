package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"github.com/veltab/veltab/internal/cdp"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

type mcpTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func schema(required []string, properties map[string]any) map[string]any {
	out := map[string]any{"type": "object", "properties": properties}
	if len(required) > 0 {
		out["required"] = required
	}
	return out
}

func strProp() map[string]any  { return map[string]any{"type": "string"} }
func intProp() map[string]any  { return map[string]any{"type": "integer"} }
func boolProp() map[string]any { return map[string]any{"type": "boolean"} }

var mcpTools = []mcpTool{
	{"veltab_list_profiles", "List profiles with status.", schema(nil, map[string]any{})},
	{"veltab_create_profile", "Create a profile (not started unless start=true, matching REST). timezone/lang 'auto' detects from exit IP (through proxy if set). seed must be in [1, 2^31).",
		schema([]string{"name"}, map[string]any{"name": strProp(), "timezone": strProp(), "lang": strProp(), "language": strProp(), "proxy": strProp(), "seed": intProp(), "start": boolProp(), "startUrl": strProp(), "tags": map[string]any{"type": "array", "items": strProp()}})},
	{"veltab_start_profile", "Start a profile.", schema([]string{"id"}, map[string]any{"id": strProp()})},
	{"veltab_stop_profile", "Stop a profile (login state persists).", schema([]string{"id"}, map[string]any{"id": strProp()})},
	{"veltab_delete_profile", "Delete a profile and its data (delete_data=false keeps the data volume).", schema([]string{"id"}, map[string]any{"id": strProp(), "delete_data": boolProp()})},
	{"veltab_calibrate_profile", "Calibrate timezone/language to exit IP.", schema([]string{"id"}, map[string]any{"id": strProp()})},
	{"veltab_geo", "Detect exit IP geo, optionally through a proxy.", schema(nil, map[string]any{"proxy": strProp()})},
	{"veltab_takeover_url", "Human takeover URL path. mode watch (default, view-only) or control (lease).",
		schema([]string{"id"}, map[string]any{"id": strProp(), "mode": strProp()})},
	{"veltab_cdp_url", "CDP endpoint path for Playwright connectOverCDP.", schema([]string{"id"}, map[string]any{"id": strProp()})},
	{"veltab_lease", "Check or release the human control lease.",
		schema([]string{"id"}, map[string]any{"id": strProp(), "action": strProp()})},
	{"veltab_screenshot", "Screenshot current page (JPEG).", schema([]string{"id"}, map[string]any{"id": strProp()})},
	{"veltab_snapshot", "List interactive elements with refs for click/type.",
		schema([]string{"id"}, map[string]any{"id": strProp(), "tab_id": strProp()})},
	{"veltab_click", "Click by ref, selector, or x/y.",
		schema([]string{"id"}, map[string]any{"id": strProp(), "ref": intProp(), "selector": strProp(), "x": map[string]any{"type": "number"}, "y": map[string]any{"type": "number"}, "tab_id": strProp()})},
	{"veltab_type", "Type into element by ref or selector.",
		schema([]string{"id", "text"}, map[string]any{"id": strProp(), "ref": intProp(), "selector": strProp(), "text": strProp(), "submit": boolProp(), "clear": boolProp(), "tab_id": strProp()})},
	{"veltab_scroll", "Scroll by dy or element into view.",
		schema([]string{"id"}, map[string]any{"id": strProp(), "dy": map[string]any{"type": "number"}, "ref": intProp(), "selector": strProp(), "tab_id": strProp()})},
	{"veltab_wait_for", "Wait for text or selector (timeout_ms clamped to 60000).",
		schema([]string{"id"}, map[string]any{"id": strProp(), "text": strProp(), "selector": strProp(), "timeout_ms": intProp(), "tab_id": strProp()})},
	{"veltab_tabs", "List/new/close/activate tabs.",
		schema([]string{"id"}, map[string]any{"id": strProp(), "action": strProp(), "url": strProp(), "tab_id": strProp()})},
	{"veltab_downloads", "List downloads or fetch one as base64.",
		schema([]string{"id"}, map[string]any{"id": strProp(), "filename": strProp()})},
	{"veltab_upload", "Upload base64 file into a file input.",
		schema([]string{"id", "filename", "content_base64"}, map[string]any{"id": strProp(), "filename": strProp(), "content_base64": strProp(), "selector": strProp(), "ref": intProp(), "tab_id": strProp()})},
	{"veltab_navigate", "Navigate current tab and wait for load.",
		schema([]string{"id", "url"}, map[string]any{"id": strProp(), "url": strProp(), "tab_id": strProp()})},
	{"veltab_evaluate", "Evaluate JavaScript in current page.",
		schema([]string{"id", "expression"}, map[string]any{"id": strProp(), "expression": strProp(), "tab_id": strProp()})},
	{"veltab_page_text", "Visible page text, truncated.",
		schema([]string{"id"}, map[string]any{"id": strProp(), "max_chars": intProp(), "tab_id": strProp()})},
}

func textResult(value any) map[string]any {
	text, ok := value.(string)
	if !ok {
		data, _ := json.MarshalIndent(value, "", "  ")
		text = string(data)
	}
	return map[string]any{"content": []map[string]any{{"type": "text", "text": text}}}
}

// maxMCPBodyBytes bounds MCP request bodies. It is generous
// enough for base64 file uploads (veltab_upload) while still
// capping memory; exceeding it is an explicit error, never a
// silent truncation.
const maxMCPBodyBytes = 32 << 20

func (s *Server) handleMCP(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params struct {
			Name            string         `json:"name"`
			Arguments       map[string]any `json:"arguments"`
			ProtocolVersion string         `json:"protocolVersion"`
		} `json:"params"`
	}
	if err := readJSONLimit(r, &body, maxMCPBodyBytes); err != nil {
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "too large") {
			status = http.StatusRequestEntityTooLarge
		}
		writeJSON(w, status, map[string]any{
			"jsonrpc": "2.0", "id": nil,
			"error": map[string]any{"code": -32600, "message": err.Error()},
		})
		return
	}
	if body.ID == nil {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	reply := func(result any) {
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": "2.0", "id": json.RawMessage(body.ID), "result": result,
		})
	}
	switch body.Method {
	case "initialize":
		version := body.Params.ProtocolVersion
		if version == "" {
			version = "2025-03-26"
		}
		reply(map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "veltab", "version": "1.0.0"},
		})
	case "ping":
		reply(map[string]any{})
	case "tools/list":
		reply(map[string]any{"tools": mcpTools})
	case "tools/call":
		args := body.Params.Arguments
		if args == nil {
			args = map[string]any{}
		}
		s.Audit.Record("mcp", "tool:"+body.Params.Name,
			map[string]any{"profile": args["id"]})
		result, err := s.mcpCall(r.Context(), body.Params.Name, args)
		if err != nil {
			reply(map[string]any{
				"isError": true,
				"content": []map[string]any{{"type": "text", "text": "Error: " + err.Error()}},
			})
			return
		}
		reply(result)
	default:
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": "2.0", "id": json.RawMessage(body.ID),
			"error": map[string]any{"code": -32601, "message": "method not found"},
		})
	}
}

// clampWaitTimeout bounds veltab_wait_for timeouts to [0, 60s].
func clampWaitTimeout(timeoutMs int) int {
	if timeoutMs < 0 {
		return 0
	}
	if timeoutMs > 60000 {
		return 60000
	}
	return timeoutMs
}

func argString(args map[string]any, key string) string {
	v, _ := args[key].(string)
	return v
}

func argBool(args map[string]any, key string, fallback bool) bool {
	if v, ok := args[key].(bool); ok {
		return v
	}
	return fallback
}

func (s *Server) requireProfile(args map[string]any) (*store.Profile, error) {
	p := s.Store.ProfileByIDOrName(argString(args, "id"))
	if p == nil {
		return nil, fmt.Errorf("profile not found: %s", argString(args, "id"))
	}
	return p, nil
}

// withPage runs fn against a page session, respecting human lease.
func (s *Server) withPage(ctx context.Context, p *store.Profile, tabID string,
	fn func(*cdp.Session) (map[string]any, error)) (map[string]any, error) {
	if holder := s.Lease.HumanLease(p.ID); holder != "" {
		return nil, fmt.Errorf(
			"human (%s) is controlling this profile; page operations are paused until they release control", holder)
	}
	s.Lease.AutomationSeen(p.ID)
	ip := s.Profiles.RunningIP(ctx, p)
	if ip == "" {
		return nil, fmt.Errorf("profile not running")
	}
	session, err := cdp.DialPage(ctx, ip, tabID)
	if err != nil {
		return nil, err
	}
	defer session.Close()
	return fn(session)
}

const snapshotJS = `(() => {
  const els = [...document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[contenteditable="true"]')];
  const out = []; let ref = 0;
  for (const el of els) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none') continue;
    ref += 1; el.setAttribute('data-fp-ref', String(ref));
    out.push({ref, tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || undefined,
      role: el.getAttribute('role') || undefined,
      text: (el.innerText || el.value || '').trim().slice(0, 80) || undefined,
      placeholder: el.getAttribute('placeholder') || undefined,
      ariaLabel: el.getAttribute('aria-label') || undefined,
      href: el.href || undefined, disabled: !!el.disabled || undefined,
      checked: el.checked || undefined,
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2)});
    if (out.length >= 200) break;
  }
  return {url: location.href, title: document.title, elements: out};
})()`

func targetExpr(args map[string]any) string {
	if ref, ok := args["ref"].(float64); ok {
		return fmt.Sprintf("document.querySelector('[data-fp-ref=\"%d\"]')", int(ref))
	}
	if selector := argString(args, "selector"); selector != "" {
		quoted, _ := json.Marshal(selector)
		return "document.querySelector(" + string(quoted) + ")"
	}
	return ""
}

func (s *Server) mcpCall(ctx context.Context, name string, args map[string]any) (map[string]any, error) {
	switch name {
	case "veltab_list_profiles":
		var out []profile.Status
		for _, p := range s.Store.Profiles() {
			out = append(out, s.Profiles.Status(ctx, p))
		}
		if out == nil {
			out = []profile.Status{}
		}
		return textResult(map[string]any{"profiles": out}), nil
	case "veltab_geo":
		detected, err := s.Geo.Detect(ctx, argString(args, "proxy"), true)
		if err != nil {
			return nil, err
		}
		return textResult(map[string]any{"geo": detected}), nil
	case "veltab_create_profile":
		var seed int64
		if raw, present := args["seed"]; present && raw != nil {
			v, ok := raw.(float64)
			if !ok || v != float64(int64(v)) {
				return nil, fmt.Errorf("seed must be an integer in [1, %d)", int64(profile.MaxSeed)+1)
			}
			seed = int64(v)
			if err := profile.ValidateSeed(seed, true); err != nil {
				return nil, err
			}
		}
		language := argString(args, "lang")
		if language == "" {
			language = argString(args, "language")
		}
		var tags []string
		if rawTags, ok := args["tags"].([]any); ok {
			for _, rawTag := range rawTags {
				if tag, ok := rawTag.(string); ok {
					tags = append(tags, tag)
				}
			}
		}
		p, err := s.Profiles.Create(ctx, profile.CreateSpec{
			Name: argString(args, "name"), Timezone: argString(args, "timezone"),
			Language: language, Proxy: argString(args, "proxy"),
			Tags: tags, StartURL: argString(args, "startUrl"),
			Seed: seed,
			// Default to not starting, matching REST /v1.
			Start: argBool(args, "start", false),
		})
		if err != nil {
			return nil, err
		}
		return textResult(map[string]any{"profile": s.Profiles.Status(ctx, p)}), nil
	}

	p, err := s.requireProfile(args)
	if err != nil {
		return nil, err
	}
	tabID := argString(args, "tab_id")

	rejectIfHumanLease := func() error {
		if holder := s.Lease.HumanLease(p.ID); holder != "" {
			return fmt.Errorf("human (%s) holds the control lease; wait for release", holder)
		}
		return nil
	}

	switch name {
	case "veltab_start_profile":
		if err := s.Profiles.Start(ctx, p); err != nil {
			return nil, err
		}
		return textResult(map[string]any{"profile": s.Profiles.Status(ctx, p)}), nil
	case "veltab_stop_profile":
		if err := rejectIfHumanLease(); err != nil {
			return nil, err
		}
		if err := s.Profiles.Stop(ctx, p); err != nil {
			return nil, err
		}
		return textResult(map[string]any{"profile": s.Profiles.Status(ctx, p)}), nil
	case "veltab_delete_profile":
		if err := rejectIfHumanLease(); err != nil {
			return nil, err
		}
		if err := s.Profiles.Delete(ctx, p, argBool(args, "delete_data", true)); err != nil {
			return nil, err
		}
		return textResult(map[string]any{"ok": true, "deleted": p.Name}), nil
	case "veltab_calibrate_profile":
		if err := rejectIfHumanLease(); err != nil {
			return nil, err
		}
		detected, changed, err := s.Profiles.Calibrate(ctx, p)
		if err != nil {
			return nil, err
		}
		return textResult(map[string]any{
			"profile": s.Profiles.Status(ctx, p), "geo": detected, "changed": changed,
		}), nil
	case "veltab_takeover_url":
		mode := argString(args, "mode")
		if mode == "" {
			mode = "watch"
		}
		if mode != "watch" && mode != "control" {
			return nil, fmt.Errorf("mode must be watch or control")
		}
		if mode == "control" {
			if holder, ok := s.Lease.TryAcquire(p.ID, "mcp", false); !ok {
				return nil, fmt.Errorf("human (%s) holds the control lease", holder)
			}
		}
		return textResult(map[string]any{
			"mode":     mode,
			"url_path": s.takeoverURL(p, "mcp", mode),
		}), nil
	case "veltab_cdp_url":
		return textResult(map[string]any{
			"cdp_path": "/cdp/" + p.ID,
			"note":     "chromium.connectOverCDP(gatewayOrigin + cdp_path, { headers: { Authorization: 'Bearer <API_KEY>' } })",
		}), nil
	case "veltab_lease":
		if action := argString(args, "action"); action != "" && action != "release" && action != "check" {
			return nil, fmt.Errorf("lease action must be check or release")
		}
		if argString(args, "action") == "release" {
			if holder := s.Lease.HumanLease(p.ID); holder != "" && holder != "mcp" {
				return nil, fmt.Errorf("cannot force-release human (%s) lease from MCP", holder)
			}
			s.Lease.Release(p.ID, "mcp", false)
		}
		state := s.Lease.State(p.ID)
		return textResult(map[string]any{
			"profile": p.Name, "controller": state.Controller,
			"leaseHolder": state.LeaseHolder, "viewers": state.Viewers,
		}), nil
	case "veltab_screenshot":
		if err := rejectIfHumanLease(); err != nil {
			return nil, err
		}
		img, err := s.screenshot(ctx, p)
		if err != nil {
			return nil, err
		}
		return map[string]any{"content": []map[string]any{{
			"type": "image", "data": base64.StdEncoding.EncodeToString(img),
			"mimeType": "image/jpeg",
		}}}, nil
	case "veltab_snapshot":
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			value, err := session.Evaluate(ctx, snapshotJS)
			if err != nil {
				return nil, err
			}
			return textResult(value), nil
		})
	case "veltab_click":
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			var x, y float64
			if expr := targetExpr(args); expr != "" {
				value, err := session.Evaluate(ctx, fmt.Sprintf(
					`(() => { const el = %s; if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return {x: r.x + r.width/2, y: r.y + r.height/2}; })()`, expr))
				if err != nil || value == nil {
					return nil, fmt.Errorf("element not found")
				}
				point, _ := value.(map[string]any)
				x, _ = point["x"].(float64)
				y, _ = point["y"].(float64)
			} else if args["x"] != nil && args["y"] != nil {
				x, _ = args["x"].(float64)
				y, _ = args["y"].(float64)
			} else {
				return nil, fmt.Errorf("ref, selector, or x/y required")
			}
			for _, eventType := range []string{"mousePressed", "mouseReleased"} {
				if err := session.Call(ctx, "Input.dispatchMouseEvent", map[string]any{
					"type": eventType, "x": x, "y": y, "button": "left", "clickCount": 1,
				}, nil); err != nil {
					return nil, err
				}
			}
			time.Sleep(500 * time.Millisecond)
			pageURL, _ := session.Evaluate(ctx, "location.href")
			return textResult(map[string]any{"ok": true, "url": pageURL}), nil
		})
	case "veltab_type":
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			expr := targetExpr(args)
			if expr == "" {
				return nil, fmt.Errorf("ref or selector required")
			}
			clear := "false"
			if argBool(args, "clear", false) {
				clear = "true"
			}
			value, err := session.Evaluate(ctx, fmt.Sprintf(
				`(() => { const el = %s; if (!el) return false; el.scrollIntoView({block:'center'}); el.focus(); if (%s) { el.value=''; el.dispatchEvent(new Event('input',{bubbles:true})); } return true; })()`,
				expr, clear))
			if err != nil || value != true {
				return nil, fmt.Errorf("element not found")
			}
			if err := session.Call(ctx, "Input.insertText",
				map[string]any{"text": argString(args, "text")}, nil); err != nil {
				return nil, err
			}
			if argBool(args, "submit", false) {
				for _, eventType := range []string{"keyDown", "keyUp"} {
					_ = session.Call(ctx, "Input.dispatchKeyEvent", map[string]any{
						"type": eventType, "key": "Enter", "code": "Enter",
						"windowsVirtualKeyCode": 13,
					}, nil)
				}
			}
			time.Sleep(500 * time.Millisecond)
			pageURL, _ := session.Evaluate(ctx, "location.href")
			return textResult(map[string]any{"ok": true, "url": pageURL}), nil
		})
	case "veltab_scroll":
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			if expr := targetExpr(args); expr != "" {
				_, _ = session.Evaluate(ctx, fmt.Sprintf(
					"(() => { const el = %s; if (el) el.scrollIntoView({block:'center'}); return !!el; })()", expr))
			} else {
				dy, _ := args["dy"].(float64)
				if dy == 0 {
					dy = 600
				}
				_, _ = session.Evaluate(ctx, fmt.Sprintf("window.scrollBy(0, %v)", dy))
			}
			time.Sleep(300 * time.Millisecond)
			scrollY, _ := session.Evaluate(ctx, "window.scrollY")
			return textResult(map[string]any{"ok": true, "scrollY": scrollY}), nil
		})
	case "veltab_wait_for":
		timeout := 15000
		if v, ok := args["timeout_ms"].(float64); ok {
			timeout = int(v)
		}
		timeout = clampWaitTimeout(timeout)
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			deadline := time.Now().Add(time.Duration(timeout) * time.Millisecond)
			for time.Now().Before(deadline) {
				var expr string
				if selector := argString(args, "selector"); selector != "" {
					quoted, _ := json.Marshal(selector)
					expr = "!!document.querySelector(" + string(quoted) + ")"
				} else {
					quoted, _ := json.Marshal(argString(args, "text"))
					expr = "document.body && document.body.innerText.includes(" + string(quoted) + ")"
				}
				value, err := session.Evaluate(ctx, expr)
				if err == nil && value == true {
					return textResult(map[string]any{"ok": true, "found": true}), nil
				}
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(500 * time.Millisecond):
				}
			}
			return textResult(map[string]any{"ok": false, "found": false, "timeout_ms": timeout}), nil
		})
	case "veltab_tabs":
		return s.mcpTabs(ctx, p, args)
	case "veltab_downloads":
		return s.mcpDownloads(ctx, p, args)
	case "veltab_upload":
		return s.mcpUpload(ctx, p, args)
	case "veltab_navigate":
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			_ = session.Call(ctx, "Page.enable", nil, nil)
			loaded := session.On("Page.loadEventFired")
			var nav struct {
				ErrorText string `json:"errorText"`
			}
			if err := session.Call(ctx, "Page.navigate",
				map[string]any{"url": argString(args, "url")}, &nav); err != nil {
				return nil, err
			}
			if nav.ErrorText != "" {
				return nil, fmt.Errorf("navigate failed: %s", nav.ErrorText)
			}
			select {
			case <-loaded:
			case <-time.After(20 * time.Second):
			}
			title, _ := session.Evaluate(ctx, "document.title")
			return textResult(map[string]any{
				"ok": true, "url": argString(args, "url"), "title": title,
			}), nil
		})
	case "veltab_evaluate":
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			value, err := session.Evaluate(ctx, argString(args, "expression"))
			if err != nil {
				return nil, err
			}
			return textResult(map[string]any{"result": value}), nil
		})
	case "veltab_page_text":
		maxChars := 8000
		if v, ok := args["max_chars"].(float64); ok {
			maxChars = int(v)
		}
		return s.withPage(ctx, p, tabID, func(session *cdp.Session) (map[string]any, error) {
			value, err := session.Evaluate(ctx, fmt.Sprintf(
				"document.body ? document.body.innerText.slice(0, %d) : ''", maxChars))
			if err != nil {
				return nil, err
			}
			return textResult(value), nil
		})
	}
	return nil, fmt.Errorf("unknown tool: %s", name)
}

func (s *Server) mcpTabs(ctx context.Context, p *store.Profile, args map[string]any) (map[string]any, error) {
	action := argString(args, "action")
	switch action {
	case "", "list", "new", "close", "activate":
	default:
		return nil, fmt.Errorf("tabs action must be list, new, close, or activate")
	}
	if action == "new" || action == "close" || action == "activate" {
		if holder := s.Lease.HumanLease(p.ID); holder != "" {
			return nil, fmt.Errorf("human (%s) holds the control lease; wait for release", holder)
		}
	}
	ip := s.Profiles.RunningIP(ctx, p)
	if ip == "" {
		return nil, fmt.Errorf("profile not running")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	switch action {
	case "new":
		target := argString(args, "url")
		if target == "" {
			target = "about:blank"
		}
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPut,
			"http://"+ip+":9222/json/new?"+url.QueryEscape(target), nil)
		if err == nil {
			if resp, err := http.DefaultClient.Do(req); err == nil {
				resp.Body.Close()
			}
		}
	case "close":
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet,
			"http://"+ip+":9222/json/close/"+url.PathEscape(argString(args, "tab_id")), nil)
		if err == nil {
			if resp, err := http.DefaultClient.Do(req); err == nil {
				resp.Body.Close()
			}
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(800 * time.Millisecond):
		}
	case "activate":
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet,
			"http://"+ip+":9222/json/activate/"+url.PathEscape(argString(args, "tab_id")), nil)
		if err == nil {
			if resp, err := http.DefaultClient.Do(req); err == nil {
				resp.Body.Close()
			}
		}
	}
	pages, err := cdp.ListPages(ctx, ip)
	if err != nil {
		return nil, err
	}
	tabs := []map[string]any{}
	for _, page := range pages {
		tabs = append(tabs, map[string]any{
			"tab_id": page.ID, "title": page.Title, "url": page.URL,
		})
	}
	return textResult(map[string]any{"tabs": tabs}), nil
}

func (s *Server) mcpDownloads(ctx context.Context, p *store.Profile, args map[string]any) (map[string]any, error) {
	if filename := argString(args, "filename"); filename != "" {
		safe := filepath.Base(filename)
		data, err := s.Docker.ArchiveGet(ctx, "fp-"+p.ID, "/data/Downloads/"+safe)
		if err != nil {
			return nil, fmt.Errorf("download not found: %s", safe)
		}
		content := firstTarEntry(data)
		if content == nil || len(content) > 10<<20 {
			return nil, fmt.Errorf("file too large or empty")
		}
		return textResult(map[string]any{
			"filename": safe, "size": len(content),
			"content_base64": base64.StdEncoding.EncodeToString(content),
		}), nil
	}
	data, err := s.Docker.ArchiveGet(ctx, "fp-"+p.ID, "/data/Downloads")
	if err != nil {
		return textResult(map[string]any{"downloads": []any{}}), nil
	}
	downloads := []map[string]any{}
	for name, content := range tarEntries(data) {
		if !strings.HasSuffix(name, "/") {
			downloads = append(downloads, map[string]any{
				"filename": filepath.Base(name), "size": len(content),
			})
		}
	}
	return textResult(map[string]any{"downloads": downloads}), nil
}

func (s *Server) mcpUpload(ctx context.Context, p *store.Profile, args map[string]any) (map[string]any, error) {
	if holder := s.Lease.HumanLease(p.ID); holder != "" {
		return nil, fmt.Errorf("human (%s) holds the control lease; wait for release", holder)
	}
	safe := filepath.Base(argString(args, "filename"))
	data, err := base64.StdEncoding.DecodeString(argString(args, "content_base64"))
	if err != nil {
		return nil, fmt.Errorf("invalid content_base64")
	}
	if err := s.Profiles.StageUpload(ctx, p, safe, data); err != nil {
		return nil, err
	}
	return s.withPage(ctx, p, argString(args, "tab_id"),
		func(session *cdp.Session) (map[string]any, error) {
			_ = session.Call(ctx, "DOM.enable", nil, nil)
			var doc struct {
				Root struct {
					NodeID int `json:"nodeId"`
				} `json:"root"`
			}
			if err := session.Call(ctx, "DOM.getDocument",
				map[string]any{"depth": 1}, &doc); err != nil {
				return nil, err
			}
			selector := argString(args, "selector")
			if selector == "" {
				if ref, ok := args["ref"].(float64); ok {
					selector = fmt.Sprintf("[data-fp-ref=\"%d\"]", int(ref))
				} else {
					selector = `input[type="file"]`
				}
			}
			var node struct {
				NodeID int `json:"nodeId"`
			}
			if err := session.Call(ctx, "DOM.querySelector", map[string]any{
				"nodeId": doc.Root.NodeID, "selector": selector,
			}, &node); err != nil || node.NodeID == 0 {
				return nil, fmt.Errorf("file input not found: %s", selector)
			}
			if err := session.Call(ctx, "DOM.setFileInputFiles", map[string]any{
				"nodeId": node.NodeID,
				"files":  []string{"/data/uploads/" + safe},
			}, nil); err != nil {
				return nil, err
			}
			return textResult(map[string]any{
				"ok": true, "filename": safe, "size": len(data),
			}), nil
		})
}
