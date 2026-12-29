# ADR-0052: Promotion refresh is verified, and the client queue never discards a frame unpainted

- Status: Accepted
- Date: 2026-12-29
- Related: ADR-0049 (double-buffered mode switch), ADR-0050
  (promotion waits for painted content), ADR-0051 (promotion
  requests a full frame refresh — its diagnosis stands; this
  ADR supersedes its remedy, which proved insufficient alone)

## Context

Production re-verification of the ADR-0051 fix (release
0.0.33) failed with the same shape as the original defect:
on a freshly restarted instance, Watch → Take over under
Scale = Original promoted with the old frame up throughout,
then rendered a persistently black content area (30 s+;
remote window chrome fragments visible; input worked — the
remote browser navigated — only the picture was black).
Take over → Watch under Original was black the same way.
Setting Scale = Fit restored the live picture instantly.

The re-test itself was verified valid before any code was
touched: the instance's container record shows it booted the
0.0.33 image digest pinned by the cloud deployment (not the
pre-fix 0.0.32 digest), and the production-served console
chunk carrying the player is byte-identical to a local build
of the pinned release and contains the promotion refresh.

Why the ADR-0051 refresh did not repaint, from the vendored
client's code and the observed evidence:

- The client's frame queue (`Display._asyncRenderQPush`)
  holds at most 3 frames. When a rect of a newer frame
  arrived while the oldest queued frame was still incomplete
  (its image rects still decoding), the oldest frame was
  discarded unpainted ("Old frame dropped"). A discarded rect
  is a cumulative framebuffer delta the server believes was
  delivered: the server re-sends a region only when it
  changes or when a non-incremental request asks for the
  whole frame. On a static remote screen, discarded regions
  are never re-sent — the promoted picture keeps exactly the
  holes the queue dropped. The production symptom (window
  chrome painted, content area black) is that fingerprint: a
  partially painted first frame, not a never-painted one.
- The ADR-0051 refresh is requested at the worst moment: at
  promotion, the initial frame's burst is still draining
  through the same queue, so the refresh response competes
  with the burst and can lose rects the same way.
- Under Fit, the picture healed instantly because the resize
  flow requests a full frame after the burst has drained —
  a full frame requested into a quiet queue paints
  completely. Nothing under Original ever made that second,
  late request.

A local reproduction line (the 0.0.33 image and console,
driven headless and headed, with client CPU throttling,
added latency, a throttled stream, and the browser
container capped at the production 0.25 vCPU) did not
reproduce the loss: the local server drains each frame
before the next arrives, so the queue never holds an
incomplete frame when a newer one lands. The queue's drop
branch is nonetheless reachable only under the production
pacing, and the three facts above pin the loss to it.

## Decision

Close the loss at both ends; the ADR-0049/0050 switch design
is unchanged, and nothing here special-cases a scale — the
mechanism was observed under Original only because Fit's
resize flow already made the late request that heals it.

1. **The client never discards a queued frame unpainted.**
   In `_asyncRenderQPush`, the supersede branch
   force-completes the oldest frame
   (`_asyncFrameComplete(0, true)` — the path the
   ready-frame branch already used) instead of shifting it
   out: its received rects paint in order, and rects still
   decoding are skipped by the force path. Received deltas
   now always reach the canvas.
2. **`refresh` flushes before it requests.** The client's
   `refresh` seam action first force-paints every queued
   frame (`Display.flushQueuedFrames()`) and then sends its
   non-incremental full-frame request, so the requested frame
   repaints into a drained queue instead of joining the
   burst it is meant to repair.
3. **The shell verifies the promotion and re-asks while the
   picture is still blank.** After a promotion, the shell
   re-samples the promoted frame's canvas on the
   `POST_PROMOTION_CHECK_DELAYS_MS` schedule; while the
   sample reads blank it posts `refresh` to the now-live
   frame, so a full frame is requested again after the burst
   has drained. Content or an unreadable sample ends the
   checks; the schedule is bounded and keyed to the promoted
   session, so a black desktop is left alone after the last
   check and a superseding session cancels the rest.

## Consequences

- A mode switch under any scale lands on a completely
  painted picture: the first frame can no longer lose
  regions in the queue, and any loss that still occurs is
  repaired by a verified re-request within seconds instead
  of waiting for the user to toggle a setting.
- The client change also repairs the same loss outside
  switches: any stream burst (including a watch stream's
  first frame) keeps every received rect.
- Cost is bounded: at most two extra full frames per switch,
  and only while the promoted canvas still samples blank.
- The fix spans the console package (post-promotion
  verification) and the browser image (the forked client's
  queue and refresh changes, recorded in the fork's
  UPSTREAM.md and guarded by `verify.mjs`). Both must ship;
  either half alone degrades to the previous behavior rather
  than breaking.
