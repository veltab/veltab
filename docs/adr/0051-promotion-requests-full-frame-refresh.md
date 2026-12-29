# ADR-0051: Promotion asks the incoming client for a full frame refresh

- Status: Accepted
- Date: 2026-12-29
- Related: ADR-0049 (double-buffered mode switch), ADR-0050
  (promotion waits for painted content — its gate stands;
  this ADR closes the hole the gate cannot see)

## Context

Production acceptance of the 0.0.32 switch found a
reproducible defect the content gate cannot rule out: with
the player's Scale set to Original (1:1), a Watch → Take over
switch completed — old frame up throughout, "Switching"
badge shown, promotion happened — but the promoted control
stream then rendered fully black (only fragments of the
remote window chrome visible), never recovered on its own
(15 s+), and ignored clicks visually. Reproduced 2/2.
Switching Scale back to Fit restored the live picture
instantly; under Fit, switching worked in both directions.

The mechanism, from the vendored client's code:

- The client's painting is purely update-driven. Rects are
  queued per frame and flushed by a `requestAnimationFrame`
  callback (`Display._pushAsyncFrame`); a queued frame that
  is superseded before painting is dropped unpainted ("Old
  frame dropped" in `_asyncRenderQPush`). Nothing ever
  repaints the current framebuffer on its own, and after
  promotion the shell sent the promoted frame nothing. On a
  static remote screen the server sends no further updates,
  so a promoted stream whose first frame never reached the
  canvas stays black indefinitely.
- The content gate (ADR-0050) samples the pending canvas's
  backing store. That proves the client *received* a
  picture; it cannot prove the picture is what the user will
  see once the frame is promoted — a frame lost between
  receipt and paint passes the sample and still lands black.
- The failure is specific to Original because of the
  client's resize modes. Original maps to the client's
  `resize=off`: `scaleViewport` stays false and
  `_updateScale` pins `display.scale = 1.0`, so the client's
  resize machinery is inert — no autoscale, no `_rescale`.
  Under Fit (`resize=scale`), a scale application runs
  `_rescale`, which schedules `_pushAsyncFrame` and re-lays
  the canvas; that is exactly what the acceptance run
  observed when toggling Scale to Fit resurrected the
  picture instantly. Under Original, no post-promotion path
  ever forces a repaint.

## Decision

At promotion, the shell posts a `refresh` message to the
pending frame before flipping it live. The message is a new
action on the forked client's existing parent-message seam
(`kasm-client/app/ui.js`, guarded by `verify.mjs` and
recorded in the fork's UPSTREAM.md local patches): the
client answers with its own `_requestFullRefresh()` — the
non-incremental framebuffer update request it already sends
when its quality settings change — so the server re-sends
the whole frame and the client repaints it through the
normal path.

- The refresh is posted on every promotion, in both
  directions and under every scale: it costs one full frame
  per switch and removes the whole class, instead of
  special-casing the one scale where the hole was observed.
- The content gate is unchanged: it still decides *when* to
  promote. The refresh decides that what promotes is
  repainted completely, whether the gate passed on a real
  sample, on the cap, or on an unavailable sample.
- No other seam changes: quality, resize, and clipboard
  messages keep their meanings; the refresh carries no
  payload and changes no client setting.

## Consequences

- A mode switch under Original lands on a live picture
  without the user toggling scale; Fit behavior is
  unchanged apart from one extra full frame per switch.
- The fix spans two artifacts: the console package (the new
  `kasmRefreshMessage` payload and the promotion call) and
  the browser image (the forked client's new seam action).
  Both must ship for the fix to take effect; the console
  half alone posts a message an older client ignores, which
  degrades to the pre-fix behavior rather than breaking.
