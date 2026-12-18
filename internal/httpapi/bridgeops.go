package httpapi

import (
	"context"
	"encoding/base64"
	"fmt"
	"path/filepath"
	"time"

	"github.com/veltab/veltab/internal/bridge"
	"github.com/veltab/veltab/internal/store"
)

// withBridgePage runs fn against the in-container camoucat bridge,
// with the same human-lease and running checks as withPage.
func (s *Server) withBridgePage(ctx context.Context, p *store.Profile,
	fn func(*bridge.Client) (map[string]any, error)) (map[string]any, error) {
	if holder := s.Lease.HumanLease(p.ID); holder != "" {
		return nil, fmt.Errorf(
			"human (%s) is controlling this profile; page operations are paused until they release control", holder)
	}
	s.Lease.AutomationSeen(p.ID)
	ip := s.Profiles.RunningIP(ctx, p)
	if ip == "" {
		return nil, fmt.Errorf("profile not running")
	}
	return fn(bridge.New(ip))
}

// bridgeOpMap invokes a bridge op and normalizes its value to a map:
// maps pass through, nil becomes an empty map, and any other value is
// wrapped under "value". Bridge errors propagate verbatim.
func bridgeOpMap(ctx context.Context, c *bridge.Client, op string, args map[string]any) (map[string]any, error) {
	v, err := c.Op(ctx, op, args)
	if err != nil {
		return nil, err
	}
	if v == nil {
		return map[string]any{}, nil
	}
	if m, ok := v.(map[string]any); ok {
		return m, nil
	}
	return map[string]any{"value": v}, nil
}

// mcpBridgeCall routes camoucat MCP page tools to the bridge.
func (s *Server) mcpBridgeCall(ctx context.Context, p *store.Profile, name string, args map[string]any) (map[string]any, error) {
	tabID := argString(args, "tab_id")
	withTab := func(opArgs map[string]any) map[string]any {
		if tabID != "" {
			opArgs["tab_id"] = tabID
		}
		return opArgs
	}
	switch name {
	case "veltab_snapshot":
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			m, err := bridgeOpMap(ctx, c, "snapshot", withTab(map[string]any{}))
			if err != nil {
				return nil, err
			}
			return textResult(m), nil
		})
	case "veltab_click":
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			opArgs := map[string]any{}
			if v, ok := args["ref"]; ok {
				if f, ok := v.(float64); ok {
					opArgs["ref"] = f
				}
			}
			if v, ok := args["selector"]; ok {
				opArgs["selector"] = v
			}
			if v, ok := args["x"]; ok {
				opArgs["x"] = v
			}
			if v, ok := args["y"]; ok {
				opArgs["y"] = v
			}
			withTab(opArgs)
			if _, err := bridgeOpMap(ctx, c, "click", opArgs); err != nil {
				return nil, err
			}
			if err := sleepCtx(ctx, 500*time.Millisecond); err != nil {
				return nil, err
			}
			eval, err := bridgeOpMap(ctx, c, "evaluate", map[string]any{"expression": "location.href"})
			if err != nil {
				return nil, err
			}
			pageURL, _ := eval["result"].(string)
			return textResult(map[string]any{"ok": true, "url": pageURL}), nil
		})
	case "veltab_type":
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			opArgs := map[string]any{
				"text":   argString(args, "text"),
				"clear":  argBool(args, "clear", false),
				"submit": argBool(args, "submit", false),
			}
			if v, ok := args["ref"]; ok {
				if f, ok := v.(float64); ok {
					opArgs["ref"] = f
				}
			}
			if v, ok := args["selector"]; ok {
				opArgs["selector"] = v
			}
			withTab(opArgs)
			if _, err := bridgeOpMap(ctx, c, "type", opArgs); err != nil {
				return nil, err
			}
			if err := sleepCtx(ctx, 500*time.Millisecond); err != nil {
				return nil, err
			}
			eval, err := bridgeOpMap(ctx, c, "evaluate", map[string]any{"expression": "location.href"})
			if err != nil {
				return nil, err
			}
			pageURL, _ := eval["result"].(string)
			return textResult(map[string]any{"ok": true, "url": pageURL}), nil
		})
	case "veltab_scroll":
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			opArgs := map[string]any{}
			hasTarget := false
			if v, ok := args["ref"]; ok {
				if f, ok := v.(float64); ok {
					opArgs["ref"] = f
					hasTarget = true
				}
			}
			if sel := argString(args, "selector"); sel != "" {
				opArgs["selector"] = sel
				hasTarget = true
			}
			if !hasTarget {
				dy, _ := args["dy"].(float64)
				if dy == 0 {
					dy = 600
				}
				opArgs["dy"] = dy
			}
			withTab(opArgs)
			res, err := bridgeOpMap(ctx, c, "scroll", opArgs)
			if err != nil {
				return nil, err
			}
			if err := sleepCtx(ctx, 300*time.Millisecond); err != nil {
				return nil, err
			}
			return textResult(map[string]any{"ok": true, "scrollY": res["scrollY"]}), nil
		})
	case "veltab_wait_for":
		timeout := 15000
		if v, ok := args["timeout_ms"].(float64); ok {
			timeout = int(v)
		}
		timeout = clampWaitTimeout(timeout)
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			opArgs := map[string]any{"timeout_ms": timeout}
			if selector := argString(args, "selector"); selector != "" {
				opArgs["selector"] = selector
			} else {
				opArgs["text"] = argString(args, "text")
			}
			withTab(opArgs)
			m, err := bridgeOpMap(ctx, c, "wait_for", opArgs)
			if err != nil {
				return nil, err
			}
			return textResult(m), nil
		})
	case "veltab_navigate":
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			opArgs := withTab(map[string]any{"url": argString(args, "url")})
			m, err := bridgeOpMap(ctx, c, "navigate", opArgs)
			if err != nil {
				return nil, err
			}
			return textResult(m), nil
		})
	case "veltab_evaluate":
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			opArgs := withTab(map[string]any{"expression": argString(args, "expression")})
			m, err := bridgeOpMap(ctx, c, "evaluate", opArgs)
			if err != nil {
				return nil, err
			}
			return textResult(m), nil
		})
	case "veltab_page_text":
		maxChars := 8000
		if v, ok := args["max_chars"].(float64); ok {
			maxChars = int(v)
		}
		return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
			opArgs := withTab(map[string]any{"max_chars": maxChars})
			v, err := c.Op(ctx, "page_text", opArgs)
			if err != nil {
				return nil, err
			}
			return textResult(v), nil
		})
	case "veltab_tabs":
		return s.mcpBridgeTabs(ctx, p, args)
	case "veltab_upload":
		return s.mcpBridgeUpload(ctx, p, args)
	}
	return nil, fmt.Errorf("unknown tool: %s", name)
}

func (s *Server) mcpBridgeTabs(ctx context.Context, p *store.Profile, args map[string]any) (map[string]any, error) {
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
	normalized := action
	if normalized == "" {
		normalized = "list"
	}
	opArgs := map[string]any{"action": normalized}
	switch action {
	case "new":
		target := argString(args, "url")
		if target == "" {
			target = "about:blank"
		}
		opArgs["url"] = target
	case "close", "activate":
		opArgs["tab_id"] = argString(args, "tab_id")
	}
	m, err := bridgeOpMap(ctx, bridge.New(ip), "tabs", opArgs)
	if err != nil {
		return nil, err
	}
	return textResult(m), nil
}

func (s *Server) mcpBridgeUpload(ctx context.Context, p *store.Profile, args map[string]any) (map[string]any, error) {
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
	tabID := argString(args, "tab_id")
	return s.withBridgePage(ctx, p, func(c *bridge.Client) (map[string]any, error) {
		opArgs := map[string]any{
			"filename": safe,
			"path":     "/data/uploads/" + safe,
			"size":     len(data),
		}
		if selector := argString(args, "selector"); selector != "" {
			opArgs["selector"] = selector
		} else if ref, ok := args["ref"].(float64); ok {
			opArgs["ref"] = ref
		}
		if tabID != "" {
			opArgs["tab_id"] = tabID
		}
		if _, err := bridgeOpMap(ctx, c, "upload", opArgs); err != nil {
			return nil, err
		}
		return textResult(map[string]any{"ok": true, "filename": safe, "size": len(data)}), nil
	})
}
