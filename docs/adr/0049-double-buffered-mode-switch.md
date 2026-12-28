# ADR-0049: Mode switches are double-buffered, never torn down

- Status: Accepted
- Date: 2026-12-29
- Related: ADR-0014 (takeover lease), ADR-0042 (live session
  state model)

## Context

Switching between watch and control used to rebuild the
player end to end: the host issued a session in the new mode,
the player remounted, the KasmVNC frame reloaded behind the
opaque connecting mask, a new WebSocket authenticated as the
other Kasm user, and the mask lifted only when the first frame
arrived. The user watched a black reconnect — one to three
seconds on the happy path, and far longer whenever the first
connect attempt stalled into the retry arithmetic — for what
is conceptually a permission change on a stream they were
already looking at.

The obvious alternative, one persistent control connection
whose input is gated client-side in watch mode, is not
available: input rights are granted by the Kasm server per
connection, by authenticated user (the read-only user cannot
send input at the protocol level, and there is no
mid-connection re-authentication), and a control session's
issuance is what acquires the lease — holding one open from
page load would make merely watching disturb automation and
other holders, which ADR-0042 forbids.

## Decision

A mode switch is a buffered swap, executed by the player
through the pure state machine in
`packages/console/src/remote-player-logic`:

- The requested session loads in a second, hidden frame
  underneath the live one. It swaps in only when its client
  reports `connected` (first frame in); the old frame is
  unloaded only after the swap. While a switch is buffered,
  the connecting mask never shows and the live frame's input
  is frozen — in the control → watch direction the lease is
  already released, so nothing may keep claiming control
  through the old frame.
- The detail page no longer drops the live session on
  control exits (Return to AI, lease expiry, the stale-view
  backstop): it hands the player the landing watch session
  directly, so there is no no-live gap to flash through. A
  failed landing from a control view is retried by the
  stale-control backstop, which keeps firing because the
  lease is already gone.
- A pending frame that cannot connect is retried in place
  with backoff, then discarded, with one automatic resync
  through the host's reconnect seam. The live frame is never
  remounted, flickered, or discarded by a failed switch; a
  failed issuance (e.g. a lease held elsewhere) never
  reaches the player at all.
- A same-mode re-issuance (reconnect token refresh) still
  replaces the live frame in place: its picture is already
  down, so there is nothing to protect by buffering.

Lease semantics are unchanged: issuance still acquires,
watch still takes no lease, and the toolbar's quality and
scale selections — player-local state — now survive a
switch because the player no longer remounts.
