# ADR-0007: KasmVNC replaces x11vnc/noVNC; player shell frames the Kasm client

Status: accepted (batch 3, KasmVNC stage A — open-source image,
agent, shared player).

## Context

The browser image ran Xvfb + Openbox + fingerprint Chromium with
two x11vnc instances scraping the display (control on 5900,
view-only on 5901) behind websockify/noVNC (6080/6081). The shared
RemotePlayer drove stock noVNC's RFB core directly. Quality tiers
were client-side RFB settings only: nothing stopped a client from
asking the server for more than its tier allowed.

KasmVNC 1.4.0 (official bookworm .deb, pinned by SHA-256 in the
image Dockerfile) is a different shape:

- It is its own X server (Xkasmvnc). There is no Xvfb to scrape,
  so the dual-x11vnc topology cannot be carried over.
- It deliberately breaks the RFB spec; stock noVNC / legacy VNC
  clients cannot drive it. Its web client is a noVNC fork with
  Kasm extensions, served by the server itself together with the
  WebSocket on one port (6901 here).
- Access control is per Kasm user in `~/.kasmpasswd`
  (`kasmvncpasswd`): read, write (mouse/keyboard), owner. A user
  without write receives frames but the server drops its input.
- Encoding is configured in `~/.vnc/kasmvnc.yaml`. Many encoding
  settings can be overridden by the client **unless**
  `runtime_configuration.allow_client_to_override_kasm_server_settings`
  and `allow_override_standard_vnc_server_settings` are false.
- The client hides its control bar when the `show_control_bar`
  URL parameter is absent, accepts settings via URL parameters
  (`quality`, `dynamic_quality_min/max`, `framerate`,
  `compression`, `video_quality`, `view_only`, `resize`,
  `path`, …), and talks to a parent frame via postMessage:
  parent→client `setvideoquality` / `resize` / `clipboardsnd` /
  `terminate`, client→parent `connection_state` / `clipboardrx` /
  `fullscreen` / `disconnectrx`. (All verified against the 1.4.0
  client bundle and `kasmvncserver -help` / the shipped
  `kasmvnc_defaults.yaml`, not from memory.)

## Decision

1. **One KasmVNC instance per container** on display :99,
   loopback 127.0.0.1:6901, SSL off inside the container (the
   gateway is the TLS/auth boundary, as before). Openbox runs
   from the Kasm xstartup; Chromium is unchanged. Three
   operational details verified by running the 1.4.0 server:
   the snakeoil TLS files must exist even with SSL off (the
   image generates them; chrome joins the ssl-cert group);
   `network.udp.public_ip` is pinned to 127.0.0.1 because Xvnc
   exits when its WebRTC STUN query fails and WebRTC is unused;
   Kasm's brute-force blacklist is disabled
   (`blacklist_threshold: 0`) because it would blacklist the
   shared loopback/gateway address — the gateway is the auth
   boundary and injects auth on every request.
2. **Mode split by Kasm user, not by instance.** Two users are
   created at container start: `veltab` (read+write, password =
   the profile's existing `VNC_PASSWORD`) and `veltab-view`
   (read-only; password derived as `sha256("veltab-watch-v1:" +
   control)` hex, first 32 chars — `auth.KasmWatchPassword` in
   the agent, identical derivation in the entrypoint). The
   gateway injects the matching Basic Auth when proxying page,
   assets and WebSocket for the token's mode; Kasm passwords
   never appear in any browser-visible URL. The scoped takeover
   token flow is unchanged.
3. **Quality tiers are server caps.** The agent gains
   `QUALITY_TIER` config (`smooth` | `clear`, default `clear`),
   passed into the container at creation; the entrypoint renders
   `~/.vnc/kasmvnc.yaml` from it:

   | setting (kasmvnc.yaml) | smooth | clear |
   | --- | --- | --- |
   | `encoding.max_frame_rate` | 15 | 60 |
   | `encoding.rect_encoding_mode.min_quality` | 3 | 7 |
   | `encoding.rect_encoding_mode.max_quality` | 5 | 9 |
   | `encoding.video_encoding_mode.jpeg_quality` | 4 | -1 (auto) |
   | `encoding.video_encoding_mode.webp_quality` | 4 | -1 (auto) |
   | `encoding.video_encoding_mode.max_resolution` | ≤1280x720 | native |
   | `runtime_configuration.allow_client_to_override_kasm_server_settings` | false | true |
   | `runtime_configuration.allow_override_standard_vnc_server_settings` | false | true |

   On smooth, a client requesting higher quality/fps is clamped
   by the server: with override disabled the server ignores
   client encoding settings, and dynamic quality never exceeds
   `max_quality` 5 at 15 fps. On clear, the shell's smooth/clear
   switch is a client request inside the native ceiling.
   The takeover-url response carries `qualityTier` and
   `clearQualityEntitled` (optional, back-compatible).
4. **The shared player frames the Kasm client.** RemotePlayer no
   longer embeds the stock noVNC RFB core (`@novnc/novnc`
   removed). It iframes the session page URL inside the shell
   with `show_control_bar` absent (client UI hidden), drives
   quality/scale/clipboard via the postMessage seams above, and
   reads status from `connection_state`. Shell responsibilities
   (status bar, lease countdown, viewer count, scaling,
   fullscreen, clipboard, reconnect, watch heartbeat) are
   unchanged. `RemoteSession` gains optional `qualityTier` /
   `clearQualityEntitled`; when clear is not entitled the clear
   option stays visible but locked with a one-line paid-feature
   hint (all 8 locales).
5. **Pop-out** keeps opening the standalone page URL; there the
   Kasm control bar remains available (explicit user choice to
   leave the shell).

## Consequences

- Watch is enforced by the Kasm server's permission model
  (read-only user), replacing x11vnc `-viewonly`.
- Tier changes apply to newly created containers; a running
  container keeps the tier it was created with (same lifecycle
  as other container env).
- The framed-client design is the closest possible shell
  integration: KasmVNC's protocol cannot be driven by an
  external RFB core, so the client must run as a page; the
  shell hides its UI and owns every control around it.
- `stretch` scale maps to the client's `scale` resize mode
  (Kasm has no aspect-breaking stretch).
