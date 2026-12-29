# ADR-0057: Stream disconnects are recorded, and the reconnect mask belongs to the shell's loop only

- Status: Accepted
- Date: 2026-12-30
- Related: ADR-0042 (the reconnect never settles), ADR-0007
  (KasmVNC player).

## Context

A watch stream's WebSocket can drop mid-session (observed in
production 2026-12-30: a real drop ~11 s after first connect,
recovered by the framed client's own auto-reconnect after a
~5–9 s black picture). Two defects made that drop worse than
it is:

1. **Zero observability.** The drop and its recovery happened
   entirely inside the framed client and the console shell. No
   server-side record existed anywhere — not in the profile's
   operation stream, not in any log — so the recurring question
   "how often do streams drop, why, and who recovers them" (the
   input the stream-transport decision waits on) had no data.
   The client's one existing drop report, `disconnectrx`, is
   suppressed by design exactly while its automatic reconnect
   handles a drop, so it never covered this case.
2. **Stacked reconnect UX.** The moment the client reported
   the drop, the shell covered the whole player with its
   opaque "Reconnecting" mask — while the client underneath
   was already working its own reconnect. A few seconds of
   client recovery presented as a total failure.

## Decision

**Record disconnect episodes in the profile's operation
stream, and split the reconnect overlay by who owns
recovery.**

- The framed client reports a drop of an established stream
  to the shell exactly once, from `disconnectFinished` — the
  one handler every disconnect funnels through — as a
  `stream_disconnect` message carrying the close reason/code
  the RFB layer captured, the auto-reconnect attempt the drop
  schedules, and whether the client's own reconnect will work
  it. Failed reconnect attempts are not re-reported.
- The shell turns an episode into two operation-stream
  entries via a new append endpoint,
  `POST /v1/profiles/{id}/stream-events` (closed wire shape in
  `@veltab/contract`, sanitized server-side; any authenticated
  profile-scoped caller may append — watching is the viewer
  role's job, and the append is telemetry, never a command):
  `streamDisconnect` (status `error`) when an established
  stream drops, with the client's reason/code when provided,
  seconds since connect, and the client attempt;
  `streamRecovered` (status `ok`) when the picture returns,
  naming `recoveredBy` — `client` or `shell` — plus the down
  duration and each side's attempt count. An episode that
  never recovers leaves the disconnect entry standing alone.
  Older client builds send no drop report; the shell then runs
  the same bookkeeping from `connection_state` transitions
  alone, with reason/code absent — never invented.
- The opaque reconnecting mask renders only when the shell's
  own re-issue loop owns recovery (client retries exhausted,
  a drop that never entered them, connect timeouts, manual
  retries). While the client is inside its own attempts, the
  shell shows at most a small non-covering hint; the toolbar
  keeps the status and the manual Reconnect action either way.

Out of scope, deliberately: changing the stream transport
(the data these entries produce decides that), and preserving
the container's Kasm log tail at stop/delete — the log is
reachable only from the live container through its sidecar,
so capturing it at teardown is a container/DO-side change of
its own, not part of this stage.

## Consequences

- Every dropped stream on a current console leaves two (or
  one, if it never came back) queryable rows with close
  code/reason, down duration, and the recovering side — the
  dataset the transport decision was waiting for.
- A ~5 s client recovery no longer presents as a failure;
  the mask's appearance now means the shell actually took
  over.
- The append endpoint is write-only telemetry with an
  allowlisted payload; it cannot be used to forge command
  entries (kinds are a closed set of two) or to store
  arbitrary detail keys.
