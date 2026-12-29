# UPSTREAM — KasmVNC web client fork

This directory is a vendored fork of the KasmVNC web client
(kasmtech/noVNC), the client that ships with the KasmVNC 1.5.2
server in the browser image. The server deliberately breaks the
RFB spec, so stock noVNC cannot drive it (see
`docs/adr/0007-kasmvnc-player.md`); we fork the official client
to rebrand it, theme it, trim its panels, and wire its locale to
the console.

## Pin

- Upstream repo: https://github.com/kasmtech/noVNC
- Pinned commit: `fa18a555e4f75ee4254f5da1098e0b8ba57ce48d`
  (master; the client that ships with KasmVNC server 1.5.2 is
  master-shaped and Vite-built. Do **not** use the `v1.3.0` tag —
  it is the previous webpack generation and does not match the
  shipped client.)
- The import commit in this repo is the pristine upstream tree at
  that commit (minus `node_modules`). Every Veltab change is a
  separate, single-theme commit on top of it, in this order:
  debrand → theme → panel trim → locale → defaults. To upgrade:
  import the new upstream commit, replay the Veltab commits onto
  it, run the compatibility checklist below, then release.

## Server compatibility (read before replaying upstream)

The deployed KasmVNC **server is 1.5.2** (official bookworm .deb,
ADR-0054) — the same protocol generation as this client. The
client sends its full native message set; `core/rfb.js` is
byte-identical to the pinned upstream commit again, and
`verify.mjs` asserts the native sends stay present.

History, kept because it is load-bearing in reverse: while the
server was 1.4.0, post-1.4.0 client→server protocol additions
were fatal (the 1.4.0 server drops the connection on the unknown
message type), so the fork gated six sends in `core/rfb.js`
(the `RFB.messages` builders were no-ops, and the 184 send site
was removed): **184 `videoEncodersRequest`** (dropped the
connection ~2 s after connect), **185 `keepAlive`** (the UI's 5 s
session interval killed every connection ~5 s after connect,
wire-verified 2026-12-15), **189 `latencyMeasurementRequest`**
(sent on input events), **178 `requestStats`** (also the 190/191
stat requests), **188 `directMouseEvent`**, and **193
`touchEvent`**. All six existed only to protect the 1.4.0 server
and were removed with the 1.5.2 upgrade. **If the server is ever
downgraded below the protocol change, the gates must come back
first** — the failure mode is silent connection drops seconds
after connect, not an error message.

Restoring 184 does **not** enable the 1.5.x video streaming mode
(H.264/H.265/AV1) in our image: the server only offers video
encoders it can actually run, which requires FFmpeg at runtime
(`video_mode_available` is false without it), and the browser
image ships no FFmpeg libraries — the 1.5.2 .deb declares none
and Xkasmvnc loads them dynamically. With no encoder to offer,
the client's stream mode stays on JPEG/WebP images, exactly as
before; the console shell never selects a video mode either.

## Local patches

- **`app/ui.js` — `refresh` parent-message action.** The console
  shell's double-buffered mode switch promotes a frame that was
  loaded hidden; under the client's `resize=off` mode nothing in
  the client ever repaints after promotion, so a promoted stream
  whose first frame was lost among superseded queued frames
  stays black on a static remote screen. The added seam action
  first flushes the display's queued frames
  (`Display.flushQueuedFrames()`, below) and then calls the
  client's own `_requestFullRefresh()` (the non-incremental
  framebuffer update request it already sends when its quality
  settings change); the shell posts it to the pending frame at
  promotion and re-posts it to the live frame when a
  post-promotion sample still finds the canvas blank.
  `verify.mjs` guards the action's presence and the flush call.
- **`core/display.js` — superseded frames are force-painted,
  never discarded.** Upstream's `_asyncRenderQPush` dropped the
  oldest queued frame unpainted when a newer frame's rect
  arrived while it was still incomplete ("Old frame dropped").
  A dropped rect is a cumulative framebuffer delta the server
  believes was delivered: it is only re-sent when its region
  changes or on a non-incremental request, so on a static
  screen the region stayed unpainted forever — the black
  content area with window chrome visible that production
  acceptance kept hitting after a mode switch. The patch
  force-completes the frame instead (`_asyncFrameComplete(0,
  true)`, the same path the ready-frame branch already used),
  painting the rects in hand in order; rects still decoding
  are skipped by the force path. The same file gains
  `flushQueuedFrames()`, which force-paints every queued frame
  oldest-first for the `refresh` seam action above.
  `verify.mjs` guards both.
- **`core/display.js` — image decode race.** Upstream's `imageRect`
  hands the WebSock receive-buffer view straight to the async
  `ImageDecoder`. The receive buffer is a fixed 4 MiB ring that is
  overwritten by later socket traffic (measured: ~73% of views had
  mutated bytes by decode completion under load), so decodes fail
  with "Failed to decode frame at index 0" — and the missing
  `.catch` turned each failure into the fatal error overlay via
  the global error handler. The patch copies the bytes
  (`arr.slice()`) before any async decode, falls back from
  `ImageDecoder` to `createImageBitmap` on failure, and catches
  both paths so a bad rect is dropped with a warning instead of
  killing the session UI. `verify.mjs` guards both properties.
  The pre-master stock client was immune: it decoded via
  `createImageBitmap(new Blob([arr]))`, and Blob construction
  copies synchronously. (What a failed decode does to the rect
  itself is covered by the next entry — since ADR-0053 a
  failed rect is never simply dropped.)
- **`core/display.js` — a failed decode never loses the rect
  (ADR-0053).** `imageRect` queued a primary-screen rect only
  after its async decode succeeded; the terminal
  `createImageBitmap` rejection only logged, so the rect
  never entered the frame queue. Its frame then completed
  only by force-eviction, with a hole where the rect was —
  and because a rect is a cumulative delta the server
  believes was delivered, the region stayed unpainted on a
  static screen, and a full-frame refresh could not heal it
  when the re-sent rect failed decode the same way (the
  black content area after a mode switch under
  Scale = Original that survived ADR-0051/0052). The patch
  makes decode a three-stage fallback chain
  (ImageDecoder -> createImageBitmap -> HTMLImageElement,
  the data-URL path secondary rects already used), queues
  the rect as `skip` — counted toward its frame, not
  painted — when every stage fails or a decode has not
  settled within 10 s, and requests a throttled full-frame
  refresh on loss (`Display._requestLossRefresh`, at most
  one per 5 s) so the region is re-sent with fresh bytes.
  `ImageDecoder` construction failures now fall into the
  chain instead of escaping `imageRect`, and the internal
  `_handleVidChunk` helper is gone (inlined into the chain's
  settle path). `verify.mjs` guards the chain, the `skip`
  queueing, and the loss refresh.
- **`core/display.js` — `viewportChangeSize` maintains the
  primary screen extent (ADR-0055).** `screens[0].x2/y2` are
  the clip extent `_processRectScreens` intersects every rect
  against. Every writer of `serverWidth/serverHeight`
  recomputes them (`getScreenSize`, `addScreen`) except
  `viewportChangeSize`, which `Display.resize()` calls at
  ServerInit — before any `getScreenSize` pass. A connection
  established under Scale = Original (resize=off) never runs
  `getScreenSize` afterwards (`_updateScale` only sets
  `display.scale`), so the extent stayed at its constructor
  value 0 and every rect not touching the top/left edge got
  zero screen locations: the frame completed, decoded, and
  queued normally, then painted nothing (the permanent black
  content area that survived ADR-0051/0052/0053 and the
  server 1.5.2 upgrade). The patch recomputes
  `vp.x2 = vp.x + vp.serverWidth` and
  `vp.y2 = vp.y + vp.serverHeight` in `viewportChangeSize`.
  `verify.mjs` guards both lines.
- **`app/ui.js` — `stream_disconnect` parent report (ADR-0057).**
  `disconnectFinished` is the one handler every disconnect
  funnels through; when the drop ends an established stream it
  now also sends the parent shell a `stream_disconnect` message
  carrying the close reason/code the RFB layer captured, the
  auto-reconnect attempt the drop schedules, and whether the
  client's own reconnect will work it. The shell records the
  episode in the profile's operation stream — a dropped stream
  otherwise left no trace outside the frame (the pre-existing
  `disconnectrx` report is suppressed exactly while automatic
  reconnect handles a drop, so it never covered this case).
  Failed reconnect attempts re-enter with `wasConnected` false
  and are not reported again. `verify.mjs` guards the report.

## Licenses (do not strip notices)

| Part | License |
|---|---|
| Core JS (`core/**`, `app/*.js`) | MPL-2.0 |
| HTML / CSS / fonts / images | BSD-2-Clause |
| Orbitron font (removed by the theme commit) | SIL OFL 1.1 |
| pako (npm dependency) | MIT |

Full texts: `LICENSE.txt`, `docs/LICENSE.OFL-1.1`.

MPL-2.0 is file-level copyleft: modified client files stay
MPL-2.0, keep their copyright notices, and their source must be
available to recipients. This repository is public, which
satisfies that; the player also links back to this repository
from its footer. The console and API are separate programs that
only embed this page and are not covered.

The KasmVNC **server** is GPLv2 and is *not* forked here — the
browser image installs the official `.deb` unmodified and only
replaces its `www` directory with this client's build output.

## Build

```sh
npm install --legacy-peer-deps   # upstream devDeps have a peer conflict
npm run build                    # Vite → dist/
```

The browser image (`image/browser/Dockerfile`) builds this
directory in a Node stage and copies `dist/` over
`/usr/share/kasmvnc/www`.

## Compatibility checklist (run on every upstream replay)

- Embed seam unchanged: parent→client `setvideoquality`,
  `resize`, `clipboardsnd`, `terminate`; client→parent
  `connection_state`, `clipboardrx`, `fullscreen`, `disconnectrx`,
  `stream_disconnect`.
- Watch (view-only user) receives frames and cannot send input;
  takeover user can.
- Server-side quality caps still bind (client cannot exceed the
  tier set in `kasmvnc.yaml`).
- `npm run verify` (Veltab checks: branding, seam, locale
  coverage) passes.
