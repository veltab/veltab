# @veltab/console

Shared Veltab console UI used by the open-source edition and
Veltab Cloud, composed only from `@veltab/ui` shadcn components
(peer dependency, together with `lucide-react`, `react`,
`react-dom`, `sonner`):

- `adapter` — `BrowserAdapter` contract + normalized
  `BrowserProfile` + capabilities (nodes / migrate /
  platformScreen / idleAutoSnapshot / roles / backup / quota /
  serverSearch / pagination / audit). Each edition implements it over its
  own API; the UI gates on capabilities, never on edition checks.
- `app-shell` — sidebar shell (brand, injected flat or grouped
  nav, user menu with 8-language switch / theme / sign out +
  injected items, mobile top bar + bottom tabs, host-controlled
  page keep-alive).
- `browser-list`, `browser-detail`, `create-browser-dialog`,
  `snapshots-dialog`, `backup-dialog`, `command-palette` (⌘K /
  Ctrl+K), `platform-banner`, `page-header`, `design-system`
  (gallery of every `@veltab/ui` component).
- `audit-page` — shared audit log table over the adapter's
  optional `listAudit` (capability `audit`).
- `markdown` — compact, safe Markdown (react-markdown +
  remark-breaks; raw HTML never rendered) for announcements;
  hosts must install the `react-markdown` / `remark-breaks`
  peer dependencies.
- `confirm-dialog` (shadcn alert-dialog), `toast` (shadcn
  sonner), `form-controls` (TagInput, AdvancedSection),
  `locale-select` (timezone/language combobox, locale switcher) —
  export APIs unchanged from the hand-written versions.
- `i18n` — 8 locales; new strings land in all 8 at once.

Host setup:

```css
@import "@veltab/ui/globals.css";
@import "@veltab/console/console.css";
```

`console.css` registers this package as a Tailwind source (it
lives in a dependency, outside automatic source detection).
Mount `<Toast>` from `@veltab/console/toast` exactly once.

Legacy `shell.css` / `components.css` were removed in pkg-v0.8.0:
no shared component used them (all styling is Tailwind utilities
over `@veltab/ui` tokens). Cloud's `apps/web/app/globals.css` still
imports both paths and must drop those two `@import` lines when it
upgrades to pkg-v0.8.0.

Versioned and released together with `@veltab/contract` from
[veltab/veltab](https://github.com/veltab/veltab) — see ADR-0006
there for how releases are published and consumed. AGPL-3.0-only.
