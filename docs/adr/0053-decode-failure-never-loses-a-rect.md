# ADR-0053: A rect that fails to decode is never lost

- Status: Accepted
- Date: 2026-12-29
- Related: ADR-0049 (double-buffered mode switch), ADR-0050
  (promotion waits for painted content), ADR-0051 (promotion
  requests a full frame refresh), ADR-0052 (promotion refresh
  is verified; the queue never discards a frame unpainted).
  This ADR supersedes ADR-0052's diagnosis as the account of
  the residual failure; the ADR-0051/0052 mechanisms stay in
  place as backstops.

## Context

Production verification of ADR-0052 (release 0.0.34) failed
with the same shape as the original defect: on a fresh
instance, 4 of 4 mode switches under Scale = Original landed
on a permanently black content area (window chrome painted;
input worked; the picture never recovered at +7 s, +18 s or
+38 s, and the ADR-0052 post-promotion refreshes did not heal
it). Switches under Fit were perfect, and applying Fit to a
live black connection healed it instantly.

This round reproduced the failure before fixing it. The
repro is the shipped 0.0.34 browser image (rootfs exported
from GHCR) with its vendored client, driven through the
console shell's two-slot switch (live connection plus a
hidden pending connection, promoted on switch), against a
test page whose content area encodes as JPEG image rects.
With decode failures injected for content-area image rects,
the unfixed client reproduced the production fingerprint
exactly: chrome regions painted, content regions black,
permanent on a static screen, and unhealed by `refresh` —
each re-requested full frame lost the same rects again,
with the queue's dropped-rect counter climbing frame after
frame (28 → 56 over the observation window). Without
injection the same setup paints completely, and local
decodes do not fail on their own: the loss needs a decode
failure, which the production environment supplies and the
local one does not (the fork's UPSTREAM.md already records
production decode failures — "Failed to decode frame at
index 0" — from the earlier receive-buffer race).

The loss point, from the vendored client's code:
`Display.imageRect` queues a primary-screen rect only after
its asynchronous decode succeeds. The terminal fallback,
`createImageBitmap`, rejected into a `.catch` that only
logged — the rect never entered the frame queue. Three
consequences compound:

- The frame's queued rect count can then reach the server's
  flip count only by force-eviction (ADR-0052), so the frame
  completes with a hole exactly where the failed rect was.
- A rect is a cumulative framebuffer delta the server
  believes was delivered; on a static screen the region is
  never re-sent, so the hole is permanent.
- A full-frame refresh cannot heal the region when the
  re-sent rect fails decode the same way — which is why the
  ADR-0051/0052 refreshes, verified present in the shipped
  0.0.34 build, changed nothing observable. A queue-side
  loss (ADR-0052's account) would have been healed by those
  refreshes landing in a drained queue; a decode-side loss
  cannot be. That asymmetry is the retrospective evidence
  that the residual loss sits in decode, not in the queue.

What makes a given production connection's content rects
fail decode was not isolated to one trigger (candidates —
receive-path byte corruption under relay pacing, a decoder
quirk in the viewing browser — are environmental), and the
fix does not depend on it: it removes the conversion of any
decode failure into a permanent hole, for every connection
and every scale. Connections established under Original
were the ones observed failing; nothing in the fix
special-cases a scale.

## Decision

In the vendored client (`kasm-client/core/display.js`,
`imageRect`), a rect always reaches the frame queue:

1. **The decode fallback chain gains its third stage.**
   ImageDecoder → createImageBitmap → HTMLImageElement (the
   data-URL path secondary-screen rects already used). A
   failure of one stage — including `ImageDecoder`
   construction throwing for an unsupported type, which
   previously escaped `imageRect` — falls through to the
   next instead of ending the rect.
2. **Total failure queues the rect as `skip`.** If every
   stage fails, or a decode has not settled within 10 s, the
   rect is queued with type `skip`: counted toward its
   frame's rect count, not painted. Frames now complete on
   their own count instead of by force-eviction, and the
   failure is logged with the rect's geometry and counted
   (`Display._lostRects`) instead of passing silently.
3. **A lost rect asks for fresh bytes.** Queueing a `skip`
   rect requests one non-incremental full-frame update from
   the server, throttled to at most one request per 5 s per
   display (`Display._requestLossRefresh`). A transient or
   path-specific failure therefore recovers on its own: the
   re-sent rect decodes through the chain and the region
   repaints within seconds.

`verify.mjs` guards all three properties, and the fork's
UPSTREAM.md records the patch.

## Consequences

- Demonstrated in the repro, same scenario before and
  after: with ImageDecoder and createImageBitmap both
  failing for content rects, the fixed client paints the
  content completely through the image-element stage (28 of
  29 initial rects). With the rect bytes themselves
  undecodable, frames complete with zero dropped rects, the
  stream stays live, and the picture recovers in full on
  the next refresh once decodes succeed again — where the
  unfixed client kept the regions black permanently.
- The ADR-0051/0052 mechanisms (promotion refresh,
  queue flush and force-paint, post-promotion verification)
  remain as backstops for queue-side loss; this change
  closes the decode-side loss they could not reach.
- Cost is bounded: the image-element stage runs only when
  both modern decoders failed a rect, and loss refreshes
  are throttled to one full frame per 5 s while losses
  occur. Healthy streams are byte-for-byte on the previous
  path.
- The change is client-only and ships with the browser
  image; the console shell is untouched this round.
