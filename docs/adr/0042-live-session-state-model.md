# ADR-0042: The live view has no settled disconnected state

- Status: Accepted
- Date: 2026-12-24
- Related: ADR-0014 (takeover lease), ADR-0041 (live-first
  detail page)

## Context

The detail page's live view used to settle into a disconnected
state on almost every exit path. Return to AI released the
control lease and tore the live session down entirely, so the
user landed on the idle panel and had to click Watch to see the
screen again. Lease expiry, a dropped stream that exhausted its
reconnect attempts, and a failed cold-mount entry all ended in
the same place: no picture, with manual re-entry as the only
way back. A running browser the user is looking at should not
require that ritual — only an explicit Disconnect is a
disconnect.

## Decision

While the detail page is open on a running profile, the live
view is effectively always connected. The transitions:

- **Watch is the resting state.** Watch by default, control
  while a takeover is held. Every control exit — Return to AI,
  lease expiry, the stale-view backstop — lands back in watch
  on the same page (`modeAfterControlExit`). The lease is
  still released as part of Return to AI and expiry; the
  landing never re-acquires it, because watch takes no lease.
- **Drops reconnect, they do not settle.** The player retries
  a dropped or never-connecting stream with backoff for as
  long as it is mounted; the failure surface reads as
  reconnecting (with a manual retry-now) instead of a dead
  end. Frame remounts retry the same session first, and every
  `MAX_RECONNECT_ATTEMPTS`-th failure escalates to a fresh
  host-issued session, since tokens are short-lived
  (`reconnectAttemptReissues`).
- **Reconnects re-issue in-mode, guarded.** A dropped session
  re-issues in its own mode (`reissueMode`), except that any
  deliberate control exit — Return to AI, expiry, the
  stale-view exit, Disconnect — latches the mount so a
  reconnect may only ever re-issue watch: control issuance
  re-acquires the lease and would silently undo the exit.
  ADR-0014's guard remains fully in force. If a control
  re-issuance fails (the lease moved to another holder), the
  reconnect degrades to watch rather than giving up the
  picture (`reissueFallbackMode`).
- **Entry failures retry as watch.** A failed cold-mount
  entry, control-exit landing, or host-side session loss is
  retried by a page-level keeper with backoff until it lands
  (`shouldHoldLiveSession`). The keeper only ever issues
  watch sessions, for the same ADR-0014 reason.
- **The only settled no-live states** are: the user clicks
  Disconnect (latched until a manual Watch / Take over), the
  profile stops or is deleted, and the user leaves the page
  (existing keep-alive/unmount semantics unchanged).

## Consequences

- Return to AI is seamless: release the lease, keep watching.
  If the lease is still held after the release (another
  holder, or the automation resumed), the existing notice
  still shows — but the landing is watch either way, since
  watching does not depend on the lease.
- A transient outage on the viewing path self-heals without
  user action, in the mode the user was in, and can never
  resurrect a control lease the user deliberately gave up.
- This supersedes two points of ADR-0041: a failed entry
  attempt no longer stays on the idle panel (it retries as
  watch), and the keeper re-enters watch after a live session
  has existed in the mount. ADR-0041's cold-mount entry itself
  and ADR-0014's no-control-resurrection rule are unchanged.
- The idle panel on a running profile now shows a
  reconnecting indicator instead of Watch / Take over while an
  entry is being (re)tried; the buttons remain the settled
  surface after an explicit Disconnect.
- The decision logic lives in pure helpers in
  `remote-player-logic.ts` (`modeAfterControlExit`,
  `reissueMode`, `reissueFallbackMode`,
  `reconnectAttemptReissues`, `shouldHoldLiveSession`),
  pinned by the console test suite.
