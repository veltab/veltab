# 0021 — Console browsers list/detail: first-principles layout

Status: accepted (2026-12-17).

## Context

Two redesign rounds of the browsers list and detail pages were
rejected by the product owner: the first optimized for monitoring
density, the second added named concepts (triage desk, cockpit,
pods). The accepted direction was derived from first principles and
confirmed on static mockups before implementation: each screen has
exactly one primary job — the list answers "are my browsers up,
what are they doing, which one do I operate", the detail is "watch
this one browser and operate it". No invented concepts, no
collapsible sections hiding configuration, icons over icon+text
where the glyph is universal, customer copy instead of manual
prose. The full derivation and coverage ledger live with the
design package; this ADR records the structural decisions that
future changes must not silently undo.

## Decision

1. **List**: card grid by default (list view toggle, persisted),
   thumbnail-first cards with a fixed-position status pill, one
   quiet meta line (controller · engine · exit · runtime), inline
   rename and proxy editing on the card, one ⋮ menu for the four
   low-frequency actions (clone / snapshots / resident / delete),
   and a creation-time **stable sort** — pushed state changes
   update cards in place and never reorder them. Errors are found
   via the red pill and the 异常 filter, not by rows jumping.
2. **Save model**: per-field save everywhere in the detail page
   (blur/Enter commits inputs, change commits selects/switches).
   There is no global save bar: the old whole-form model implied
   one apply-time for fields that do not share one (name applies
   immediately, proxy applies at next start). The proxy row
   carries the "applies at next start" note and, after a proxy
   save on a running browser, an inline save-and-restart action.
3. **Detail layout**: one thin header row (back, inline name,
   status, start/stop), the live screen as the dominant area with
   the watch/takeover band directly under it, and a flat config
   rail in cognitive order — 身份与状态 → 代理 → 平台与指纹 →
   高级 — all visible, no folding, no tabs. Vault, extensions,
   self-check details and logs/disk open as dialogs from their
   高级 rows; CDP/MCP copy actions live in 高级 as icon rows.
   The engine is read-only for non-admin users (switching stays
   an /admin operation).
4. **Opening a browser is full-screen**: the shared AppShell
   gains a `focus` mode (sidebar, mobile bar and banner hidden,
   main is a full-viewport column) that hosts enable while a
   browser detail is open. Parallel work uses real browser tabs:
   list cards and the detail header offer "open in new tab" via a
   host-supplied `detailUrl`; the open-source host addresses a
   browser as `#/browsers/<id>`. List UI state (query, filter,
   scroll) is kept for the whole session in a module-level cache
   (cleared on sign-out with the data cache), so returning from a
   detail restores the list exactly as left, however long the
   detail stayed open.
5. **Header quota numbers are gone** from the list page; a single
   warning line appears at the filter row only when active hours
   reach 80% of the plan limit or exceed it.

## Consequences

- The workbench collapsible-section state (ADR-era detail
  workbench) is removed; `browser-detail-workbench.tsx` keeps
  only the event-merge helpers.
- Behavior preserved from the sync layer: event-push merges,
  optimistic start/stop with rollback, 120s conditional fallback
  poll, lease semantics including the stale-control backstop and
  the ADR-0014 live-session restore.
- Known data degradations (no fabrication): the list runtime
  hover has no per-profile monthly total (no adapter field), the
  self-check row shows "启动后可测" while stopped (no persisted
  last result), and the logs/disk row shows actual usage only
  (no quota figure exists).
