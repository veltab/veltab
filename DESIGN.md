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
apps/web/              management UI source (Vite + React + shadcn)
packages/ui/           @veltab/ui: shadcn CLI-generated components +
                       Veiled Tab tokens (globals.css, single source)
packages/console/      @veltab/console: shared console UI for both
                       editions (shell, browser list/detail, ⌘K,
                       design-system gallery, i18n x8) over the
                       BrowserAdapter contract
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

## Visual design (shadcn, shared layer)

Base components are shadcn CLI-generated in `packages/ui`
(style radix-nova, Tailwind v4, CSS variables) and themed only
through `globals.css` tokens — generated files stay unedited.
`packages/console` composes them into the console both editions
share: sidebar shell with mobile top bar + bottom tabs, browser
list (cards/list, live thumbnails, batch actions), browser
detail (embedded remote view, self-check, settings, snapshots,
extensions, logs/disk, lease/connection/status rail), create
dialog, ⌘K command palette, and a design-system gallery
(`#/design-system` in the open-source console). Edition
differences (nodes, migrate, platform/screen, idle/auto-snapshot,
roles, backup, quota, server search, pagination) are
`BrowserAdapter` capabilities, never UI forks. Copy is concise
with direct verbs (观看 / 接管 / 启动 / 停止) in 8 locales;
locale follows the browser on first visit, then local storage.
View mode (grid/list) and theme also persist locally. No raw
color values or bare controls outside `packages/ui` — enforced
by `scripts/check-ui.mjs`.

## Design system (2026-12-19, dark-first, WCAG AA floor)

Veiled Tab logo (folded tab, indigo `#5e6ad2` → cyan
`#38bdf8` gradient, translucent folded V). Tokens: canvas
`#090b0f`, surface `#12151c`, elevated `#1a1f2b`, veil
`rgba(21,25,34,.72)` + blur 12; text tiers primary `#f8fafc`,
secondary `#b9c2ce`, muted `#909aa9` (dark) / `#171a21`,
`#454e5c`, `#5f6875` (light) — every tier ≥ 4.5:1 on every
surface on both themes. Indigo stays `#5e6ad2` for fills
(white text 4.7:1); indigo *as text* routes through
`--vt-link` (`#a5b4fc` dark, `#3f4cb8` light, ≥ 5.9:1)
including Button/Badge `variant="link"` and
`text-link`. Status running `#2dd4bf`/`#0b5d56`, warn
`#fbbf24`/`#9a4a08`, error `#f87171`/`#b3261e`, idle
`#9aa4b3`/`#525b68` (dark/light, AA on their tints) on
12%/10% tints. Generated-component alpha colors that would
drop below AA (sidebar group labels, placeholders, inactive
tabs, dark destructive tint) are rerouted to token tiers by
unlayered data-slot rules in globals.css. Geist/Inter/
HarmonyOS Sans SC; mono JetBrains Mono for data with tabular
numbers. Radius 6/8/12/9999, 4px spacing grid, motion
`cubic-bezier(.16,1,.3,1)` 150/220ms. Isolation as visual:
1px hairlines, no heavy shadows.

The `#/design-system` gallery is the living proof: sticky
anchor nav (Foundations: Color / Typography / Radius /
Motion; Components: Actions / Inputs / Data / Feedback /
Overlays / Layout), swatches read computed `--vt-*` values at
runtime, and text-tier rows carry live WCAG contrast ratios
(computed in-page, both themes) so the token floor is
re-verified by the page itself rather than asserted.
