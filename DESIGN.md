# Veltab — Design


**Every tab, a world apart. 一页一世界，彼此零关联。**

## Components

```
veltab (TypeScript monorepo, this repo)
  apps/veltab         self-hosted server (Node 24): DockerHost
                      adapter + local auth/store/audit/geo
  apps/web            console host (Vite + React SPA)
  packages/contract   wire contract: profile resource, engines,
                      guest (image) contract, MCP tools
  packages/host       host ports (Runtime/Channel/ProfileData),
                      sidecar client, FakeHost, contract tests
  packages/browser    domain: profile model, engine + proxy
                      registries, session policies, BrowserService
  packages/gateway    Hono /v1 routes, MCP endpoint, proxies
  packages/console    shared console UI (shell, list, detail)
  packages/ui         @veltab/ui: shadcn CLI-generated components
                      + Veiled Tab tokens (globals.css, single source)
  image/browser       the one browser image line (chromium/firefox
                      + profile-data sidecar)
  kasm-client/        forked KasmVNC web client (MPL-2.0)
  deploy/             compose + install assets
```

Shared packages publish to npm under `@veltab/*`, one version for
the set (ADR-0034). Veltab Cloud depends on them and is the
superset: same `BrowserService` and `/v1` routes, plus platform
modules (accounts, audit, metering, quotas, vault) and its
Cloudflare Containers adapter.

## Invariants

- Profile containers publish no host ports; all access is proxied
  through the server with authentication.
- The server process is the only component holding Docker socket
  access (self-hosted); the cloud runtime never touches Docker.
- The guest contract (`packages/contract/guest.ts`: env vars,
  ports, sidecar routes) is the single interface between control
  planes and the image; every runtime passes `hostContractTests`.
- Snapshot tar format is the contract with Veltab Cloud.
- Watch mode is server-enforced view-only VNC; control mode holds
  a lease that drops CDP and pauses MCP page operations.
- Engines are `chromium` | `firefox` everywhere users can see
  (ADR-0031); upstream project names live only in build scripts
  and ADRs.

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
differences (resident, pin, vault, quota, roles, backup,
server search, pagination) are `BrowserAdapter` capabilities,
never UI forks; the shared `http-adapter` is the only adapter
implementation. Copy is concise with direct verbs
(观看 / 接管 / 启动 / 停止) in 8 locales; locale follows the
browser on first visit, then local storage. View mode
(grid/list) and theme also persist locally. No raw color values
or bare controls outside `packages/ui` — enforced by
`scripts/check-ui.mjs`.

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
