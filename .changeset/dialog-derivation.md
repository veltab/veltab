---
"@veltab/console": patch
---

Make detail-page dialogs derive from the URL instead of being
synchronized into state by effects. The dialog a detail URL
names (/browsers/<id>/snapshots, /vault, /extensions, /logs)
used to be held in state written by three paths — a useState
seed, a URL-sync effect, and the profile-reset effect (a blanket
clear at first, then a reseed through a ref mirror) — so its
correctness depended on effect ordering against the profile
load, and a dismissed URL dialog could be reopened by any later
reset-effect run. The rendered dialog is now resolved during
render from the route plus two explicit user layers (a
hand-opened dialog, and the dismissal of the URL-named one) via
the pure helpers in detail-dialog-state.ts; no effect writes
dialog state. Cold-loaded deep links open on the first render
regardless of profile-load timing, hand-opened and hand-closed
dialogs behave as before, and route/profile changes reset the
user layers. Also adds a headless-Chrome boot-path smoke for
dialog deep links to the CI integration job, covering the built
dist served the way the server image serves it — the unit
harness (renderToString, no DOM) cannot observe this behavior.
