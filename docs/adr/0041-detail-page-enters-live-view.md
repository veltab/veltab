# ADR-0041: Opening a browser detail page enters the live view

Status: accepted (2026-12-24).

## Context

The browser detail page opened onto a static idle panel: for a
running profile the user had to click Watch before the player
acquired a watch session and connected the stream. The picture
is the point of the page — the extra click was pure friction,
called out by the user directly ("opening the detail page should
just show it directly, no need to click Watch again").

ADR-0014 already defines a cold-mount entry decision,
`restoreLiveMode`: on mount it re-entered control when a human
lease was still held by this account, or followed an explicit
`?live=` mode, and otherwise entered nothing. Its cold-mount-only
gating is a hard safety property — after any deliberate in-mount
exit (Return to AI, Disconnect, lease expiry) nothing may
auto re-enter, because control-session issuance re-acquires the
lease and would silently undo a release.

## Decision

A cold mount on a running profile always enters a live view.
`restoreLiveMode` keeps its ADR-0014 guards unchanged (no entry
once a live session has existed in the mount, at most one attempt
per mount) and its existing precedence — explicit `?live=` first,
then control restore for a human lease held by this account —
and the remaining case now returns watch instead of nothing.

Watch is the safe default entry: it is view-only, takes no lease,
and does not disturb automation or another holder. A failed entry
attempt stays on the idle panel with its Watch / Take over
buttons (the attempt latch prevents any retry loop), and a manual
Disconnect stays final for the rest of the mount. Profiles that
are not running never auto-enter; switching profiles remounts the
detail state, so the newly opened profile gets its own cold-mount
entry and the previous watch session is dropped as before.

## Consequences

- Opening a running browser's detail page shows the live picture
  directly in both editions (shared console); the Watch button
  remains on the idle panel for re-entry after a failed attempt.
- ADR-0014 is unchanged and still governs: its guards now also
  cover the watch fallback, so Disconnect and Return to AI stay
  one-click-final.
- No server change: watch session issuance semantics are
  unchanged; a detail-page view now consumes a watch session
  (and its heartbeat metering) from page open rather than from
  the first Watch click.
