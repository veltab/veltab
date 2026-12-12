# Veltab — Design


**Every tab, a world apart. 一页一世界，彼此零关联。**

## Components

```
veltab (Go binary, this repo)
  cmd/veltab          entrypoint: serve | version
  internal/config      environment configuration
  internal/store       profile/user registry (atomic JSON, interface
                       boundary for a future SQLite/Postgres store)
  internal/dockerapi   Docker Engine API client over unix socket
  internal/profile     profile lifecycle service
  internal/lease       watch/control lease + presence
  internal/geo         exit-IP geo detection (direct or via proxy)
  internal/auth        sessions, API keys, roles
  internal/audit       append-only audit log
  internal/httpapi     REST API (AIP-style), takeover/CDP proxy,
                       embedded web UI
  internal/httpapi/mcp.go  MCP server (Streamable HTTP)
apps/web/              management UI source (Vite + React + Material UI)
internal/webui/        built UI assets, embedded via go:embed
image/browser/         fingerprint-chromium profile image
deploy/                compose + install assets
```

## Invariants

- Profile containers publish no host ports; all access is proxied
  through the agent with authentication.
- The agent is the only component holding Docker socket access.
- Snapshot tar format is the contract with Veltab Cloud.
- Watch mode is server-enforced view-only VNC; control mode holds
  a lease that drops CDP and pauses MCP page operations.

## Visual design (Material)

Material UI (MUI) component system, Roboto typeface.
Navigation drawer + app bar shell; profile cards (default) or
table list; right detail drawer with snapshots/logs/self-check
tabs. Dark ink-blue canvas, sky accent, status chips
(AI working = green, human control = amber, idle = blue,
stopped = grey). Copy is short and plain in both zh-CN and en;
locale follows the browser on first visit, then local storage.
View mode (grid/list) and theme also persist locally.

## Design system (2026-12-12, dark-first)

Veiled Tab logo (folded tab, indigo `#5e6ad2` → cyan `#38bdf8`
gradient, translucent folded V). Tokens: canvas `#090b0f`,
surface `#12151c`, elevated `#1a1f2b`, veil
`rgba(21,25,34,.72)` + blur 12; text `#f8fafc`/`#94a3b8`/
`#475569`; hairline borders white .06/.12, focus indigo .65 +
3px glow; status running `#2dd4bf`, warn `#fbbf24`, error
`#f87171`, idle `#94a3b8` on 12%/10% tints. Geist/Inter/
HarmonyOS Sans SC; mono JetBrains Mono for data with tabular
numbers. Radius 6/8/12/9999, 4px spacing grid, motion
`cubic-bezier(.16,1,.3,1)` 150/220ms. Isolation as visual:
1px hairlines, no heavy shadows.
