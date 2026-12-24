# ADR-0045: Path routing and addressable detail sub-views

- Status: Accepted
- Date: 2026-12-24
- Related: ADR-0041 (detail page enters live view),
  ADR-0042 (live-session state model)

## Context

The self-hosted console routed by URL hash (`#/vault`,
`#/browsers/<id>`). Hash routes are invisible to the server,
cannot be deep-linked or bookmarked as real paths, and made the
profile detail's open-in-new-tab action a same-page anchor that
duplicated the view the user was already looking at — judged
useless on the detail page itself, while the genuinely useful
case (open *another* profile in a new tab from the list) had no
affordance at all.

## Decision

The console uses real path URLs (History API), served by the
local server's existing SPA fallback:

- Pages: `/browsers`, `/proxies`, `/vault`, `/api-keys`,
  `/audit`, `/account`, `/notifications`, `/design-system`.
- Profile detail: `/browsers/<id>`, with an optional third
  segment naming an addressable sub-view: `fingerprint` and
  `assets` select the inspector tab; `snapshots`, `vault`,
  `extensions` and `logs` open the matching dialog. The URL is
  the source of truth — in-app navigation pushes entries and
  popstate re-derives page, open browser and sub-view from the
  path.
- There is no hash compatibility shim or redirect. The product
  is in its R&D stage with no legacy-compat obligation; an old
  `#/...` link lands on the browsers page like any unmatched
  route.
- Open-in-new-tab is a real anchor everywhere it appears: the
  browsers list (card header cluster and row action area), the
  detail rail entries, the snapshot rows (the panel URL) and the
  Assets inspector entries (their sub-view URLs). The card and
  row surfaces themselves stay state-driven open actions: they
  carry nested interactive controls (select checkbox, inline
  rename, menus) that cannot legally nest inside an anchor, so
  the primary open does not become a link.

## Consequences

Hosts supply URL building, not URL state: the console takes a
`detailUrlFor(id)` builder and appends sub-view segments itself.
`BrowserDetail`'s old `detailUrl` prop is removed; editions
passing it must switch to `detailUrlFor` (plus the optional
`urlTab` / `urlDialog` route props) on their next console bump.
Sub-views without a standing view stay unaddressed: the
fingerprint selfcheck dialog (a transient run report) and the
clone dialog (a creation flow) have no URL.
