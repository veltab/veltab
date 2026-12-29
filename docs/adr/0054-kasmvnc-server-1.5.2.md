# ADR-0054: KasmVNC server 1.5.2; the client protocol gates come out

- Status: Accepted
- Date: 2026-12-29
- Related: ADR-0007 (KasmVNC player), ADR-0049–0053 (the
  mode-switch black-screen line). This ADR removes the server
  version mismatch those rounds worked around; it does not
  supersede their client-side mechanisms, which stay in place.

## Context

The browser image shipped the KasmVNC **server 1.4.0** while
the vendored web client tracks upstream master (pinned at
`fa18a555`, verified to be upstream HEAD). The two are
different protocol generations: post-1.4.0 client→server
messages are fatal against the 1.4.0 server, which drops the
connection on the unknown message type. The fork therefore
carried six send-gates in `kasm-client/core/rfb.js`
(no-op message builders and one removed send site), recorded
in `kasm-client/UPSTREAM.md`:

- 184 `videoEncodersRequest` — dropped the connection ~2 s
  after connect.
- 185 `keepAlive` — the UI's 5 s session interval killed
  every connection ~5 s after connect (wire-verified
  2026-12-15).
- 189 `latencyMeasurementRequest` — sent on input events.
- 178 `requestStats` (also the 190/191 stat requests).
- 188 `directMouseEvent` — pointer-lock direct drive.
- 193 `touchEvent` — native multi-touch forwarding.

The gates were pure compatibility debt: each existed only to
protect the 1.4.0 server. The research round after ADR-0053
established that the client has no upstream version left to
upgrade to, while the server was three minor releases behind
(1.4.0 → 1.5.2) — the remaining version debt in the stack is
the server, and every gate is interest on it.

## Decision

Upgrade the browser image to the official KasmVNC **1.5.2**
bookworm .deb (both architectures, digest-pinned as before;
note the 1.5.x release assets are named
`kasmvncserver_debian_bookworm_*` — the `debian_` infix is
new) and remove all six client send-gates, restoring
`core/rfb.js` to byte-identity with the pinned upstream
commit. `verify.mjs` now asserts the native sends are present
and no gate survives.

Configuration audit (our generated `~/.vnc/kasmvnc.yaml`
against the 1.4.0 and 1.5.2 shipped defaults): **no key we
set was renamed, removed, or changed in meaning.** The
version deltas that touch our path:

- `network.udp.public_ip` default changed `auto` →
  `127.0.0.1`. We already pin `127.0.0.1` explicitly (our
  STUN workaround became upstream's default). No action.
- New `pointer.game_mode` (default `false`) — pinned to
  `false` in the generated yaml so clients are never forced
  into direct-drive relative mouse.
- New `server.allow_environment_variables_to_override_config_settings`
  (default `false`; 1.5.0 added env-var config overrides
  behind it) — pinned to `false`, restoring the 1.4.0
  property that the generated file owns the configuration.
- New `encoding.video_streaming_mode` (the H.264/H.265/AV1
  streaming feature) stays **off** — structurally, not by a
  setting: the server offers video encoders only when FFmpeg
  is loadable at runtime (`video_mode_available` in
  EncodeManager), the 1.5.2 .deb declares no FFmpeg
  libraries, and the image installs none. With no encoder to
  offer, the client's stream mode remains JPEG/WebP images;
  the console shell never selects a video mode either. There
  is no "off" value for `video_streaming_mode.codec` (the
  config validator requires a non-empty codec list), so we
  deliberately do not set the key.
- The 1.5.2 package's shlibs-generated `Depends` no longer
  lists `libwebp7` (1.4.0's did), i.e. the shipped binaries
  no longer dynamically link it. Nothing in the image needs
  to compensate; WebP rect encoding is covered by the stack
  acceptance.

The kasmvncserver CLI surface the entrypoint uses
(`-websocketPort`, `-interface`, `-geometry`, `-depth`,
`-xstartup`) and the `kasmvncpasswd -u/-w/-r` flags are
unchanged in 1.5.2, as are `~/.vnc/kasmvnc.yaml` and
`~/.kasmpasswd` handling.

## Consequences

- Client and server are the same protocol generation. The
  keepAlive the UI sends every 5 s now reaches a server that
  expects it; native multi-touch forwarding works; the
  latency and stats requests are legal (their readouts stay
  trimmed from our UI — the builders being live does not
  resurrect the panels).
- Downgrade hazard, recorded in UPSTREAM.md: if the server
  is ever taken below the protocol change again, the six
  gates must be restored **first** — the failure mode is
  silent connection drops seconds after connect.
- The 1.5.x video streaming mode remains unavailable in the
  image (no FFmpeg). Enabling it is a separate decision that
  would start with adding FFmpeg to the image, not with a
  config flip.
- Verification status at merge: the config audit above is
  from the shipped 1.4.0/1.5.2 defaults files, and the client
  restoration is diff-verified against the pinned upstream
  commit. A runtime smoke of the 1.5.2 server (start with
  our generated config, connect, paint under resize=off) was
  **not** run before this change landed — the downloaded
  .deb's contents tripped an execution-risk check in the
  build environment, and running its binaries needs an
  explicit go-ahead. The first runtime evidence is the
  release image build plus the stack acceptance (server
  start, watch + takeover connect, Original-scale switch
  battery) that follows every image release; a failure there
  reverts the image pin, not the client (the gates' return
  is a small, known change if it is ever needed).
