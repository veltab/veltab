# ADR-0055: viewportChangeSize maintains the primary screen extent (x2/y2)

- Status: Accepted
- Date: 2026-12-29
- Related: ADR-0049–0053 (the mode-switch black-screen line),
  ADR-0054 (KasmVNC server 1.5.2). This ADR closes that line:
  the defect those rounds chased is the one below, established
  by instrumented traces on a live local stack, not by theory.

## Context

A VNC connection **established** while Scale = Original
(resize=off) never paints the page content area: the window
chrome strip paints, input works, and the state is permanent.
Connections established under Scale = Fit paint, and applying
Original to a live Fit connection paints. ADR-0051 (promotion
refresh), ADR-0052 (queue never discards), ADR-0053 (decode
fallback chain) and the server 1.4.0 → 1.5.2 upgrade
(ADR-0054) each shipped and none changed the symptom.

Instrumented diagnosis (2026-12-29, local OSS stack, server
0.0.36 / KasmVNC 1.5.2, real console, headless Chrome over
CDP; client patched in the rig only to expose
`Display`/`RFB` internals) compared three connections on one
profile:

- **Server side is blameless.** KasmVNC's EncodeManager log
  for a failing session shows one full initial frame sent:
  277 rects, 2.0736 Mpx (1920×1080).
- **The client receives, parses, and decodes everything.**
  On the failing connection: socket delivered ~1.0 MB,
  `_FBU.rect_total` reached 278, all 55 image rects decoded
  successfully (0 failures — the ADR-0053 path was not even
  exercised), the async frame queue was empty at every poll,
  and the dropped/forced/missing-flip counters stayed at 0.
  The frame **completed**; it was not stuck in the queue.
- **Almost nothing was painted.** Per-type canvas calls on
  the failing connection: 3 fillRect + 3 putImageData + 3
  VideoFrame draws, vs 106 + 116 + 55 on a working one. The
  painted rects are exactly the ones touching the top/left
  screen edge (tab strip, toolbar, a left strip in the
  screenshot) — the fingerprint of a clip test, not of a
  transport or decode failure.
- **The primary screen extent was 0.** On the failing
  connection, `Display._screens[0]` read
  `{serverWidth: 1920, serverHeight: 1080, width: 0,
  height: 0, x2: 0, y2: 0, containerWidth: 0,
  containerHeight: 0}` for the connection's whole life,
  while its canvas parent measured 1054×563. Working
  connections read `x2: 1920, y2: 1080`.
- **Causal check.** Setting `x2/y2` (and width/height) to
  the server size on the stuck connection and requesting a
  full refresh made the same connection paint 100% in all
  sampled bands (was: top 43.9%, mid 8.1%, bottom 8.1%).

Mechanism: `_processRectScreens` intersects each rect
against `(screen.x, screen.x2) × (screen.y, screen.y2)`.
With `x2 = y2 = 0`, only rects with `x == 0` or `y == 0`
earn a screen location; every other rect is counted toward
frame completion and then iterated over zero locations at
paint time — received, decoded, completed, and silently
discarded.

`x2/y2` start at 0 in the `Display` constructor. The
writers of `serverWidth/serverHeight` are `getScreenSize`,
`addScreen`, and `viewportChangeSize`; the first two also
recompute `x2/y2`, the third did not. `Display.resize()`
(at ServerInit) drives `viewportChangeSize`, so after
ServerInit the primary screen has the right server size
and a 0 extent. What repairs the extent on a Fit connection
is `RFB._updateScale()` → `autoscale()` → `getScreenSize()`.
On the resize=off path `_updateScale()` only assigns
`display.scale = 1.0`; `getScreenSize` never runs again,
and the extent stays 0 for the life of the connection.
Applying Original to a live Fit connection inherits the
already-repaired extent — hence the exact
established-under vs applied-live asymmetry.

## Decision

`Display.viewportChangeSize` now recomputes the primary
screen extent whenever it assigns the server size:

```js
vp.x2 = vp.x + vp.serverWidth;
vp.y2 = vp.y + vp.serverHeight;
```

This restores the invariant at the one writer that broke
it, in the same place and style as the existing writers,
and is mode-independent: any future path that resizes the
primary viewport without a `getScreenSize` pass inherits
correct geometry. `screens[0].width/height` are
deliberately left alone — they are container-derived
client sizes that `getScreenSize` owns, and nothing in
the paint path clips against them.

`kasm-client/verify.mjs` guards both lines, and
`kasm-client/UPSTREAM.md` records the patch.

## Verification

Demonstrated in the same instrumented rig with a client
built from this change (plus the rig-only introspection
patch), before restoring the stock bundle:

- Connection established under Scale = Original (control):
  55 VideoFrame + 106 fill + 116 putImageData paints (was
  3 + 3 + 3); sampled bands 100% / 100% / 100% (was
  43.9% / 8.1% / 8.1%). A second Original-established
  connection (watch) also painted 100%.
- No regressions in the rig: Fit-established and
  Original-applied-live connections painted 100% as
  before.
- `node verify.mjs` and `node verify.mjs --dist` pass.

Production verification (console pin + cloud deploy) is
the normal release path and remains to be done; this ADR
records the mechanism and the local demonstration.
