# ADR-0050: Switch promotion waits for the pending frame's first painted content

- Status: Accepted
- Date: 2026-12-29
- Related: ADR-0049 (double-buffered mode switch — this ADR
  corrects its promotion gate; everything else in ADR-0049
  stands)

## Context

ADR-0049's swap promoted the pending frame when its client
reported `connected`, on the assumption that the report means
"first frame in". Production acceptance disproved the
assumption: every switch, in both directions, showed a full
black picture for two to five seconds after the swap, then
the desktop reappeared. The report is the RFB handshake
completing (the client's `connect` event, posted as
`connection_state`); the first framebuffer update is produced
by the server's encoder afterwards, and on the small
container that takes seconds. The promoted frame was simply
a live stream whose canvas had not received its first frame
yet.

Two candidate explanations were checked and set aside:

- The hidden pending frame cannot paint. It can: the Kasm
  display paints through `requestAnimationFrame`, and a
  `visibility:hidden` iframe's rAF runs at full rate
  (measured: 209/209 ticks against a visible control in the
  same page). The pending client paints while hidden; the
  frames themselves arrive late.
- The client's stats channel as a content signal. The
  client can forward `bottleneck_stats` carrying its render
  FPS, but only in reply to `requestStats` — which this fork
  deliberately never sends (client message 178 is unknown to
  the 1.4.0 server, which drops the connection on it; see
  the VELTAB notes in `kasm-client/core/rfb.js`). The
  client's postMessage seam has no frame-arrival signal at
  all.

The "Switching" badge was also never observed in the
acceptance run: it renders for exactly the buffered window,
which was only the connect window — the long part of the
switch (content warm-up) happened after promotion, badge
already gone.

## Decision

Promotion is gated on painted content, executed by the pure
state machine in `packages/console/src/remote-player-logic`:

- A pending frame's `connected` report now arms a content
  gate instead of promoting (`frameReportDecision` returns
  `await-content`). The shell samples the pending frame's
  canvas every 200 ms: the framed page is served from the
  console's own origin in both editions (the token-scoped
  takeover route on the console's host), so the shell can
  read it. The sample takes the largest canvas, downscales
  it to a 16x16 grid, and the pure verdict
  (`canvasSampleHasContent`) rules: one uniform dark surface
  is the pre-frame canvas and counts as blank; anything with
  variance or a brighter surface is a picture.
- The gate promotes on the first `content` verdict. It also
  promotes on `unavailable` — where the sample cannot run,
  the switch must not strand on a check it cannot perform,
  and behavior degrades to ADR-0049's. And it promotes at
  the 8-second cap regardless of the sample, so a desktop
  that is genuinely black (a lock screen, a blank wallpaper)
  lands within a bounded wait instead of never.
- The pending slot now lives until promotion, so the
  "Switching" badge — rendered over the live frame whenever
  a switch is buffered — spans the whole wait, and the live
  picture stays up for all of it.

Nothing else from ADR-0049 changes: the mask still shows
only with no usable frame, failure paths never touch the
live frame, lease semantics are untouched, and a same-mode
re-issuance still replaces the live frame in place.

## Consequences

A switch completes when the new stream demonstrably shows
the desktop, not when its handshake finishes; the perceived
cost of a slow first frame moves from a black screen to a
badge over the still-live picture. The shell reads the
framed client's canvas — a deliberate, contained coupling
(size and pixel sample only, no reliance on the client's
internals), with an automatic fallback wherever the read is
not possible.
