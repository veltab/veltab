# 0022 — Console detail single-row bars, browser rail, pinning, upgrade gate, and clone dialog

Status: accepted (2026-12-17).

## Context

Following the first-principles console layout in ADR-0021, operating
feedback exposed four friction points across the shared `@veltab/console`
surface:

1. **Detail vertical budget and browser switching**: wrapping header
   and footer strips stole vertical space from the remote viewport,
   and switching between browsers from full-screen `focus` mode
   required returning to the list page or opening another browser tab.
2. **Frequently used profiles in large fleets**: pure creation-time
   ordering (ADR-0021 decision 1 / sort decision E) prevented rows
   from jumping on state changes, but gave operators with dozens of
   profiles no way to keep primary profiles at the top.
3. **Plan-limit dead ends in Cloud**: locked clear video quality and
   quota errors (`ACTIVE_HOURS_EXCEEDED`, `CONCURRENT_LIMIT_EXCEEDED`,
   resident slot exhaustion) surfaced only as disabled controls or raw
   error banners instead of opening the host's upgrade flow.
4. **Silent one-click cloning**: cloning immediately from the menu
   created a duplicate with a server-generated name without letting
   the user pick a name, preventing collisions up front, or clarifying
   that settings and sign-in data are copied while the fingerprint
   seed is regenerated.

## Decision

1. **Detail layout — single-row top/bottom bars + collapsible left
   browser rail**:
   - The detail header is a single non-wrapping row (rail toggle when
     host-wired, back, truncating inline name, status pill, pin toggle
     when supported, open-in-new-tab hidden on `max-sm`, start/stop).
   - The subordinate facts strip (`controller · runtime · exit`) merges
     into the right end of the single-row status/operation bar below
     the stage (`exit` hides on `max-lg` while running to avoid
     crowding; when stopped, a single-row facts strip remains visible).
   - Duplicate "held by other" chrome inside `RemotePlayer` is removed
     in favor of the detail status row's full holder + countdown +
     force-takeover band, and the toolbar's inline clear-locked text
     moves into the `Select` item lock tooltip.
   - When the host supplies `onSelectProfile`, `BrowserDetail` renders
     `BrowserRail` on the far left (260px static column on `>=lg`,
     fixed overlay drawer with backdrop on `<lg`; open state persisted
     in `veltab.detailRail.open`, density in `veltab.detailRail.view`).
2. **Profile pinning (amendment to ADR-0021 sort decision E)**:
   per explicit product-owner direction, `sortProfiles` now partitions
   profiles into two groups — `pinned === true` first, unpinned second
   — and preserves creation-time ascending stable order within each
   group. Runtime state pushes still never reorder items within their
   group. Pin controls use `ArrowUpToLine` / `ArrowDownToLine` (since
   `Pin` is reserved for resident slots) and are gated on
   `capabilities.pin` (`pinned` is registered in `contract.json` as
   Cloud-only until self-hosted persistence lands).
3. **Host-provided upgrade gate (`UpgradeGateContext`)**:
   `@veltab/console/upgrade-gate` defines a context callback taking an
   `UpgradeReason` (`"quality" | "active-hours" | "concurrency" |
   "resident-slots"`). Cloud provides the upgrade modal implementation;
   when no provider is mounted (the open-source edition and standalone
   players), components fall back to their existing disabled option or
   localized toast/inline error behavior.
4. **Clone confirmation dialog (`CloneBrowserDialog`)**:
   cloning from both the list menu and the detail rail opens a dialog
   prefilled with an auto-incremented `<name> 2` (`3`, `4`…) default,
   states the copy scope (settings and sign-in data copied,
   fingerprint seed generated fresh), and validates non-empty and
   unique names against active browsers before calling
   `adapter.clone(id, name)`.

## Consequences

- `packages/contract` adds canonical `pinned` (`oss: null`, `cloud:
  "pinned"`) and feature-matrix entry `profile-pin` (`oss: planned`,
  `cloud: done`); generated Go and TypeScript contract views stay in
  sync.
- The open-source web host wires `onSelectProfile` into
  `BrowserDetail` for in-place browser switching while leaving
  `capabilities.pin` unset and providing no `UpgradeGateContext`.
