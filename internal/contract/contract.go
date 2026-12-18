// Code generated from packages/contract/contract.json by packages/contract/scripts/generate.mjs. DO NOT EDIT.

// Package contract holds the API/MCP contract shared with Veltab
// Cloud. The source of truth is packages/contract/contract.json;
// this file is generated from it and must not be edited by hand.
package contract

// Version is the contract version; bump on breaking changes.
const Version = 1

// Shared defaults. Both editions must use these values.
const (
	LeaseMinutes           = 10
	IdleStopMinutes        = 30
	SeedMin                = 1
	SeedMax                = 2147483647
	ScreenshotQuality      = 55
	TakeoverDefault        = "watch"
	MCPMaxBodyBytes        = 33554432
	MaxSnapshotsPerProfile = 10
	WaitForMaxTimeoutMs    = 60000
)

// ErrorStatusHTTP maps AIP-193 google.rpc status names to HTTP codes.
var ErrorStatusHTTP = map[string]int{
	"ABORTED":             409,
	"ALREADY_EXISTS":      409,
	"FAILED_PRECONDITION": 412,
	"INTERNAL":            500,
	"INVALID_ARGUMENT":    400,
	"NOT_FOUND":           404,
	"PERMISSION_DENIED":   403,
	"RESOURCE_EXHAUSTED":  429,
	"UNAUTHENTICATED":     401,
	"UNAVAILABLE":         503,
}

// HTTPErrorStatus is the reverse lookup used when a handler only
// knows the HTTP code. 409 maps to ABORTED; name conflicts use
// ALREADY_EXISTS explicitly.
var HTTPErrorStatus = map[int]string{
	400: "INVALID_ARGUMENT",
	401: "UNAUTHENTICATED",
	403: "PERMISSION_DENIED",
	404: "NOT_FOUND",
	409: "ABORTED",
	412: "FAILED_PRECONDITION",
	429: "RESOURCE_EXHAUSTED",
	500: "INTERNAL",
	503: "UNAVAILABLE",
}

// ProfileField records one canonical profile field and each
// edition's wire name (empty when the edition does not expose it).
type ProfileField struct {
	Canonical string
	Type      string
	OSS       string
	Cloud     string
}

// ProfileFields is the canonical profile resource shape.
var ProfileFields = []ProfileField{
	{Canonical: "id", Type: "string", OSS: "id", Cloud: "id"},
	{Canonical: "name", Type: "string", OSS: "name", Cloud: "displayName"},
	{Canonical: "seed", Type: "integer", OSS: "seed", Cloud: "fingerprintSeed"},
	{Canonical: "timezone", Type: "string", OSS: "timezone", Cloud: "timezone"},
	{Canonical: "language", Type: "string", OSS: "lang", Cloud: "language"},
	{Canonical: "proxy", Type: "string?", OSS: "proxy", Cloud: "proxyUri"},
	{Canonical: "tags", Type: "string[]", OSS: "tags", Cloud: "tags"},
	{Canonical: "startUrl", Type: "string?", OSS: "startUrl", Cloud: "startUrl"},
	{Canonical: "extensions", Type: "string[]", OSS: "extensions", Cloud: "extensions"},
	{Canonical: "createdAt", Type: "string", OSS: "createdAt", Cloud: "createTime"},
	{Canonical: "startedAt", Type: "string?", OSS: "startedAt", Cloud: "startedAt"},
	{Canonical: "running", Type: "boolean", OSS: "running", Cloud: "state"},
	{Canonical: "controller", Type: "string", OSS: "controller", Cloud: "controller"},
	{Canonical: "leaseHolder", Type: "string?", OSS: "leaseHolder", Cloud: "leaseHolder"},
	{Canonical: "leaseExpiresAt", Type: "integer?", OSS: "leaseExpiresAt", Cloud: "leaseExpiresAt"},
	{Canonical: "idleStopMinutes", Type: "integer", OSS: "", Cloud: "idleStopMinutes"},
	{Canonical: "backend", Type: "string", OSS: "", Cloud: "backend"},
	{Canonical: "resident", Type: "boolean", OSS: "", Cloud: "resident"},
	{Canonical: "pinned", Type: "boolean", OSS: "", Cloud: "pinned"},
	{Canonical: "cameraPassthrough", Type: "boolean", OSS: "cameraPassthrough", Cloud: "cameraPassthrough"},
	{Canonical: "platform", Type: "string?", OSS: "platform", Cloud: "platform"},
	{Canonical: "engine", Type: "string?", OSS: "engine", Cloud: "engine"},
}

// Engine is one fingerprint engine in the shared catalog:
// the creation-time choices and their capability facts (ADR-0027).
type Engine struct {
	ID           string
	Name         string
	Primary      bool
	StrictSignIn bool
	CDP          bool
	Camera       bool
	Playwright   bool
}

// Engines is the fingerprint engine catalog, in choice order.
var Engines = []Engine{
	{ID: "camoucat", Name: "Camoucat", Primary: true, StrictSignIn: true, CDP: false, Camera: false, Playwright: true},
	{ID: "clearcote", Name: "Clearcote", Primary: false, StrictSignIn: false, CDP: true, Camera: true, Playwright: false},
	{ID: "adryfish", Name: "Adryfish", Primary: false, StrictSignIn: false, CDP: true, Camera: true, Playwright: false},
}

// MCPTool is one MCP tool definition served by tools/list.
type MCPTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

// MCPTools is the 22-tool MCP surface, identical in both editions.
var MCPTools = []MCPTool{
	{
		Name:        "veltab_list_profiles",
		Description: "List profiles with status.",
		InputSchema: map[string]any{
			"type":       "object",
			"properties": map[string]any{},
		},
	},
	{
		Name:        "veltab_create_profile",
		Description: "Create a profile (not started unless start=true, matching REST). timezone/lang 'auto' detects from exit IP (through proxy if set). seed must be in [1, 2^31). engine 'camoucat' (default on Cloud) or 'clearcote' or 'adryfish' pins the fingerprint engine at creation.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"name"},
			"properties": map[string]any{
				"engine":   map[string]any{"type": "string"},
				"lang":     map[string]any{"type": "string"},
				"language": map[string]any{"type": "string"},
				"name":     map[string]any{"type": "string"},
				"proxy":    map[string]any{"type": "string"},
				"seed":     map[string]any{"type": "integer"},
				"start":    map[string]any{"type": "boolean"},
				"startUrl": map[string]any{"type": "string"},
				"tags":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
				"timezone": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_start_profile",
		Description: "Start a profile. Optional startUrl is saved and opened.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id":       map[string]any{"type": "string"},
				"startUrl": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_stop_profile",
		Description: "Stop a profile (login state persists).",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_delete_profile",
		Description: "Delete a profile and its data (delete_data=false keeps the data volume on self-hosted; Cloud always deletes).",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"delete_data": map[string]any{"type": "boolean"},
				"id":          map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_calibrate_profile",
		Description: "Calibrate timezone/language to exit IP.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_geo",
		Description: "Detect exit IP geo, optionally through a proxy. Cloud narrows this: arbitrary proxy probing is unsupported there, use veltab_calibrate_profile or the profile proxyCheck.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"proxy": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_takeover_url",
		Description: "Human takeover URL. mode watch (default, view-only) or control (lease).",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id":   map[string]any{"type": "string"},
				"mode": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_cdp_url",
		Description: "CDP endpoint for Playwright connectOverCDP. Not available for camoucat profiles: that engine exposes no CDP endpoint, use veltab_playwright_url (cloud) or the MCP page tools for automation instead.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_playwright_url",
		Description: "Playwright (Juggler) endpoint for camoucat profiles (Veltab Cloud only). Patched Playwright (< 1.63) only: firefox.connect(url) with an Authorization: Bearer <API key> header. Not available for Chromium-engine profiles (use veltab_cdp_url) or in the self-hosted edition.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_lease",
		Description: "Check or release the human control lease.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"action": map[string]any{"type": "string"},
				"id":     map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_screenshot",
		Description: "Screenshot current page (JPEG).",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id":     map[string]any{"type": "string"},
				"tab_id": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_snapshot",
		Description: "List interactive elements with refs for click/type.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id":     map[string]any{"type": "string"},
				"tab_id": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_click",
		Description: "Click by ref, selector, or x/y.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id":       map[string]any{"type": "string"},
				"ref":      map[string]any{"type": "integer"},
				"selector": map[string]any{"type": "string"},
				"tab_id":   map[string]any{"type": "string"},
				"x":        map[string]any{"type": "number"},
				"y":        map[string]any{"type": "number"},
			},
		},
	},
	{
		Name:        "veltab_type",
		Description: "Type into element by ref or selector.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id", "text"},
			"properties": map[string]any{
				"clear":    map[string]any{"type": "boolean"},
				"id":       map[string]any{"type": "string"},
				"ref":      map[string]any{"type": "integer"},
				"selector": map[string]any{"type": "string"},
				"submit":   map[string]any{"type": "boolean"},
				"tab_id":   map[string]any{"type": "string"},
				"text":     map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_scroll",
		Description: "Scroll by dy or element into view.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"dy":       map[string]any{"type": "number"},
				"id":       map[string]any{"type": "string"},
				"ref":      map[string]any{"type": "integer"},
				"selector": map[string]any{"type": "string"},
				"tab_id":   map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_wait_for",
		Description: "Wait for text or selector (timeout_ms clamped to 60000).",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id":         map[string]any{"type": "string"},
				"selector":   map[string]any{"type": "string"},
				"tab_id":     map[string]any{"type": "string"},
				"text":       map[string]any{"type": "string"},
				"timeout_ms": map[string]any{"type": "integer"},
			},
		},
	},
	{
		Name:        "veltab_tabs",
		Description: "List/new/close/activate tabs.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"action": map[string]any{"type": "string"},
				"id":     map[string]any{"type": "string"},
				"tab_id": map[string]any{"type": "string"},
				"url":    map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_downloads",
		Description: "List downloads or fetch one as base64.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"filename": map[string]any{"type": "string"},
				"id":       map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_upload",
		Description: "Upload base64 file into a file input.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id", "filename", "content_base64"},
			"properties": map[string]any{
				"content_base64": map[string]any{"type": "string"},
				"filename":       map[string]any{"type": "string"},
				"id":             map[string]any{"type": "string"},
				"ref":            map[string]any{"type": "integer"},
				"selector":       map[string]any{"type": "string"},
				"tab_id":         map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_navigate",
		Description: "Navigate current tab and wait for load.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id", "url"},
			"properties": map[string]any{
				"id":     map[string]any{"type": "string"},
				"tab_id": map[string]any{"type": "string"},
				"url":    map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_evaluate",
		Description: "Evaluate JavaScript in current page.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id", "expression"},
			"properties": map[string]any{
				"expression": map[string]any{"type": "string"},
				"id":         map[string]any{"type": "string"},
				"tab_id":     map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_page_text",
		Description: "Visible page text, truncated.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id":        map[string]any{"type": "string"},
				"max_chars": map[string]any{"type": "integer"},
				"tab_id":    map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_list_vault_entries",
		Description: "List credential vault entries, metadata only (never passwords). Cloud only; the self-hosted edition has no vault. Optional q matches name, site and username.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"q": map[string]any{"type": "string"},
			},
		},
	},
	{
		Name:        "veltab_reveal_vault_entry",
		Description: "Reveal one vault entry's password by entry id. Cloud only. Entries whose agent permission is ask-first refuse API-key callers with VAULT_APPROVAL_REQUIRED; every reveal is audited.",
		InputSchema: map[string]any{
			"type":     "object",
			"required": []string{"id"},
			"properties": map[string]any{
				"id": map[string]any{"type": "string"},
			},
		},
	},
}
