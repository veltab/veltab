# ADR-0014: Live-view restore is a cold-mount behavior only

Status: accepted (2026-12-15).

## Context

The browser detail view restores a live player session after a
page refresh or in a pop-out window: on mount, if no live
session is showing and the polled detail still reports a human
lease held by this account, it silently re-enters control mode.
Session issuance for control mode acquires (or renews) the
lease server-side, which is what makes the refresh case work.

Production verification on 2026-12-15 showed the restore also
firing on a *deliberate* exit. "Return to AI" drops the live
session (`setLive(null)`), then releases the lease, then opens
a watch session. The intermediate render has `live === null`
while the detail poll still shows the pre-release lease, so
the restore effect re-issued a control session — re-acquiring
the lease 122 ms after the release (audit: `lease:force_release`
at T, lease expiry re-stamped to T+10 min at T+122 ms). The
user-visible result matched the long-standing complaint: the
first "Return to AI" click switched the view to watching but
did not release control; the takeover card kept counting down
and automation stayed paused until a second, separate release.

The same hazard applied to every in-mount exit path that drops
the live session while a lease may still be on the polled
detail: Disconnect, lease-expiry fallback, and the stale-lease
backstop.

## Decision

Restore is gated to cold mounts. The decision lives in the
pure `restoreLiveMode` helper (`remote-player-logic.ts`,
unit-tested): it returns a mode only when no live session has
existed yet in this mount and no restore has been attempted.
The detail component tracks "had a live session in this mount"
with a ref set whenever the live session is non-null, and
passes it in. Explicit `?live=` (pop-out) and the lease guess
keep working on genuine cold mounts — fresh page loads and new
windows — which is the only place restore was ever wanted.

## Consequences

- Return to AI, Disconnect, and lease-expiry exits release
  exactly once and stay released; the first click is enough.
- A real page refresh while controlling still restores the
  control view (new mount, no prior live session).
- No server change: lease issuance semantics (acquire-or-renew
  on control session issuance) are unchanged and still relied
  on by the refresh path.
