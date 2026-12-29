# UPSTREAM — KasmVNC web client fork

This directory is a vendored fork of the KasmVNC web client
(kasmtech/noVNC), the client that ships with the KasmVNC 1.4.0
server in the browser image. The server deliberately breaks the
RFB spec, so stock noVNC cannot drive it (see
`docs/adr/0007-kasmvnc-player.md`); we fork the official client
to rebrand it, theme it, trim its panels, and wire its locale to
the console.

## Pin

- Upstream repo: https://github.com/kasmtech/noVNC
- Pinned commit: `fa18a555e4f75ee4254f5da1098e0b8ba57ce48d`
  (master; the client that ships with KasmVNC server 1.4.0 is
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

The deployed KasmVNC **server is 1.4.0** (official bookworm .deb),
while this client tracks a newer upstream master. Post-1.4.0
client→server protocol additions are fatal against the 1.4.0
server: it drops the connection on the unknown message type. The
fork gates every such send in `core/rfb.js` (`RFB.messages`
builders are no-ops); `verify.mjs` guards them all:

- **184 (`videoEncodersRequest`)** — sent right after ClientInit;
  the server dropped the connection ~2 s after connect (verified
  by A/B against the stock 1.4.0 client and by frame-level
  traces, 2026-12-15). Gated at the send site in
  `_negotiateStdRFB`.
- **185 (`keepAlive`)** — sent by the UI's session-timeout
  interval every 5 s; it killed **every** connection ~5 s after
  connect, leaving the console player in a permanent reconnect
  loop (wire-verified 2026-12-15: one 0xb9 byte, server close
  ~70 ms later, every cycle). The interval's local idle-timeout
  detection still runs; only the wire byte is suppressed.
- **189 (`latencyMeasurementRequest`)** — sent on input events;
  the first click or keypress of a takeover would have dropped
  the connection the same way.
- **178 (`requestStats`, also the 190/191 stat requests)** —
  stats-panel telemetry, trimmed from our UI.
- **188 (`directMouseEvent`)** — pointer-lock direct drive
  (game mode, trimmed from our UI).
- **193 (`touchEvent`)** — native multi-touch forwarding.
  Gesture-to-mouse touch (the default path) is unaffected.

Other post-1.4.0 additions (extra SetEncodings entries, the
fido2/ssh_agent unix-relay subscriptions) are tolerated by the
1.4.0 server and stay as upstream. When the server is upgraded
past the protocol change, drop the gates and this section.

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
  `connection_state`, `clipboardrx`, `fullscreen`, `disconnectrx`.
- Watch (view-only user) receives frames and cannot send input;
  takeover user can.
- Server-side quality caps still bind (client cannot exceed the
  tier set in `kasmvnc.yaml`).
- `npm run verify` (Veltab checks: branding, seam, locale
  coverage) passes.
