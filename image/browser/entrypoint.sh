#!/bin/bash
set -euo pipefail

# Re-exec as the unprivileged user after fixing volume ownership.
if [ "$(id -u)" = "0" ]; then
  chown -R chrome:chrome /data
  exec gosu chrome "$0" "$@"
fi

BROWSER_ENGINE="${BROWSER_ENGINE:-adryfish}"
if [ "$BROWSER_ENGINE" != "camoucat" ]; then
  : "${FINGERPRINT_SEED:?set FINGERPRINT_SEED to a fixed 32-bit integer per profile}"
fi
SCREEN="${SCREEN:-1920x1080x24}"
TIMEZONE="${TIMEZONE:-America/New_York}"
LANG_CODE="${LANG_CODE:-en-US}"
PROXY_SERVER="${PROXY_SERVER:-}"
CAMERA_PASSTHROUGH="${CAMERA_PASSTHROUGH:-}"
export CAMERA_PASSTHROUGH
START_URL="${START_URL:-about:blank}"
export TZ="$TIMEZONE" LANG="C.UTF-8" DISPLAY=:99

# Downloads must land in /data/Downloads: that is what
# veltab_downloads lists and what the profile volume persists.
# Chrome's default is $HOME/Downloads (/home/chrome/Downloads,
# ephemeral and invisible to the gateway), so point the profile
# prefs at /data/Downloads, never prompt, and open PDFs
# externally so they download instead of rendering in a viewer.
# (Same fix as the Cloud browser image.)
mkdir -p /data/Downloads
if [ "$BROWSER_ENGINE" != "camoucat" ]; then
mkdir -p /data/Default
python3 - <<'PYEOF'
import json, os
path = "/data/Default/Preferences"
try:
    with open(path) as handle:
        prefs = json.load(handle)
    if not isinstance(prefs, dict):
        prefs = {}
except (OSError, ValueError):
    prefs = {}
download = prefs.setdefault("download", {})
download["default_directory"] = "/data/Downloads"
download["prompt_for_download"] = False
download["directory_upgrade"] = True
prefs.setdefault("plugins", {})["always_open_pdf_externally"] = True
profile = prefs.setdefault("profile", {})
profile.setdefault("default_content_setting_values", {})[
    "automatic_downloads"
] = 1
# Camera passthrough (CAMERA_PASSTHROUGH=1, from the profile's
# cameraPassthrough setting): pre-allow camera access so sites do
# not block on a permission prompt for the fake device. Written
# only in this mode; otherwise prefs are exactly as before.
if os.environ.get("CAMERA_PASSTHROUGH") == "1":
    profile["default_content_setting_values"]["media_stream_camera"] = 1
tmp = path + ".tmp"
with open(tmp, "w") as handle:
    json.dump(prefs, handle)
os.replace(tmp, path)
PYEOF
fi
# Belt and braces: anything still resolving ~/Downloads (other
# tools, a prefs reset) lands in the same persisted directory.
if [ -d "$HOME/Downloads" ] && [ ! -L "$HOME/Downloads" ]; then
  rmdir "$HOME/Downloads" 2>/dev/null || true
fi
ln -sfn /data/Downloads "$HOME/Downloads"

rm -f /tmp/.X99-lock
rm -rf /tmp/.X11-unix/X99

# Human watch/takeover channel: KasmVNC. It replaces Xvfb (it is
# its own X server, display :99), x11vnc and websockify/noVNC: one
# process serves the desktop, its web client and the WebSocket on
# 127.0.0.1:6901 inside the container. Container ports are never
# published; the gateway authorizes every connection with a signed,
# expiring, profile- and mode-scoped token before proxying, and
# injects the KasmVNC Basic Auth itself — Kasm credentials never
# appear in any URL the browser sees.
#
# Two Kasm users in ~/.kasmpasswd carry the mode split server-side:
#   veltab       read+write (control), password = $VNC_PASSWORD
#   veltab-view  read-only (watch), password derived from the
#                control password (sha256 hex prefix; the gateway
#                derives it identically, see internal/httpapi).
# A read-only Kasm user receives frames but the server drops its
# keyboard/pointer input — the watch guarantee no longer needs a
# second VNC instance scraping the same display.
#
# Quality tiers are enforced here, server-side, via
# ~/.vnc/kasmvnc.yaml (generated below from $QUALITY_TIER, set by
# the gateway from its QUALITY_TIER config; default clear):
#   smooth: max_frame_rate 15, dynamic quality 3..5, video quality
#           4/4 capped at 1280x720, and
#           runtime_configuration.allow_client_to_override_* =
#           false, so no client setting can raise quality or frame
#           rate above the cap.
#   clear:  max_frame_rate 60, dynamic quality 7..9, video quality
#           auto at native resolution, client override allowed so
#           the player shell can switch smooth/clear client-side
#           within this ceiling.
QUALITY_TIER="${QUALITY_TIER:-clear}"
case "$QUALITY_TIER" in smooth|clear) ;; *) QUALITY_TIER=clear ;; esac
SCREEN_W="$(echo "$SCREEN" | cut -dx -f1)"
SCREEN_H="$(echo "$SCREEN" | cut -dx -f2 | cut -dx -f1)"
if [ -z "${VNC_PASSWORD:-}" ]; then
  VNC_PASSWORD="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
fi
export VNC_PASSWORD
mkdir -p "$HOME/.vnc"
python3 - <<PYEOF
import hashlib, os
tier = os.environ.get("QUALITY_TIER", "clear")
width = int("${SCREEN_W}")
height = int("${SCREEN_H}")
watch_pw = hashlib.sha256(
    ("veltab-watch-v1:" + os.environ["VNC_PASSWORD"]).encode()
).hexdigest()[:32]
with open(os.path.expanduser("~/.vnc/watch-password"), "w") as fh:
    fh.write(watch_pw + "\n")
os.chmod(os.path.expanduser("~/.vnc/watch-password"), 0o600)
if tier == "smooth":
    override = "false"
    frame_rate, qmin, qmax = 15, 3, 5
    jpeg_q, webp_q = 4, 4
    video_w, video_h = min(width, 1280), min(height, 720)
else:
    override = "true"
    frame_rate, qmin, qmax = 60, 7, 9
    jpeg_q, webp_q = -1, -1
    video_w, video_h = width, height
yaml = f"""desktop:
  resolution:
    width: {width}
    height: {height}
  allow_resize: false
  pixel_depth: 24
network:
  protocol: http
  interface: 0.0.0.0
  websocket_port: 6901
  udp:
    # WebRTC UDP transit is unused (the player never enables it;
    # everything rides the WebSocket through the gateway). Pinning
    # the public IP stops Xvnc from fatally failing its STUN
    # public-IP query on networks without UDP egress.
    public_ip: 127.0.0.1
  ssl:
    require_ssl: false
user_session:
  concurrent_connections_prompt: false
  idle_timeout: never
security:
  brute_force_protection:
    # The gateway is the auth boundary and injects Basic Auth on
    # every proxied request; Kasm's own blacklist would otherwise
    # lock out the shared loopback/gateway address after a few
    # unauthenticated asset requests. 0 disables it (verified
    # against the 1.4.0 server: -BlacklistThreshold 0).
    blacklist_threshold: 0
runtime_configuration:
  allow_client_to_override_kasm_server_settings: {override}
  allow_override_standard_vnc_server_settings: {override}
command_line:
  prompt: false
encoding:
  max_frame_rate: {frame_rate}
  rect_encoding_mode:
    min_quality: {qmin}
    max_quality: {qmax}
    consider_lossless_quality: 10
  video_encoding_mode:
    jpeg_quality: {jpeg_q}
    webp_quality: {webp_q}
    max_resolution:
      width: {video_w}
      height: {video_h}
"""
with open(os.path.expanduser("~/.vnc/kasmvnc.yaml"), "w") as fh:
    fh.write(yaml)
with open(os.path.expanduser("~/.vnc/xstartup"), "w") as fh:
    fh.write("#!/bin/sh\nopenbox &\n")
os.chmod(os.path.expanduser("~/.vnc/xstartup"), 0o755)
PYEOF
WATCH_PASSWORD="$(cat "$HOME/.vnc/watch-password")"
rm -f "$HOME/.kasmpasswd"
printf '%s\n%s\n' "$VNC_PASSWORD" "$VNC_PASSWORD" \
  | kasmvncpasswd -u veltab -w -r "$HOME/.kasmpasswd"
printf '%s\n%s\n' "$WATCH_PASSWORD" "$WATCH_PASSWORD" \
  | kasmvncpasswd -u veltab-view -r "$HOME/.kasmpasswd"
chmod 600 "$HOME/.kasmpasswd"
kasmvncserver :99 -websocketPort 6901 -interface 0.0.0.0 \
  -geometry "${SCREEN_W}x${SCREEN_H}" -depth 24 \
  -xstartup "$HOME/.vnc/xstartup" >/dev/null 2>&1 || {
    echo "kasmvncserver failed to start" >&2
    cat "$HOME"/.vnc/*.log /home/chrome/.vnc/*.log >&2 2>/dev/null || true
    exit 1
  }
for _ in $(seq 1 75); do
  [ -S /tmp/.X11-unix/X99 ] && curl -s http://127.0.0.1:6901/ >/dev/null 2>&1 && break
  sleep 0.2
done

if [ "$BROWSER_ENGINE" = "camoucat" ]; then
  # Camoucat (Firefox/Juggler) runs through the standalone Node bridge;
  # nothing below the Chromium ARGS section applies to it. The
  # bridge owns the identity blob, proxy auth (camoucore/Firefox do
  # it natively, so no gost shim) and the browser lifecycle.
  if [ -n "${FONTCONFIG_FILE:-}" ]; then
    # Stage-2 bench red line: camoucore generates its own per-launch
    # FONTCONFIG_FILE; a caller-preset one is passed through by the
    # launcher and silently zeroes the measurable font surface.
    # Never inherit one. The bridge also enforces this.
    unset FONTCONFIG_FILE
    echo "entrypoint: FONTCONFIG_FILE was set in env; unsetting (font red line)" >&2
  fi
  export CAMOUCAT_TELEMETRY=0
  export BRIDGE_DATA_DIR="${BRIDGE_DATA_DIR:-/data}"
  export CAMOUCAT_EXE="${CAMOUCAT_EXE:-/opt/camoucat/camoucat}"
  # The bridge reads TIMEZONE/LANG_CODE when it must generate a blob.
  export TIMEZONE LANG_CODE
  if [ "$CAMERA_PASSTHROUGH" = "1" ]; then
    echo "entrypoint: CAMERA_PASSTHROUGH=1 is ignored for camoucat (camera passthrough not supported yet)" >&2
  fi

  node /opt/bridge/bridge.mjs &
  BRIDGE_PID=$!
  trap 'kill -TERM "$BRIDGE_PID" 2>/dev/null || true' TERM INT

  BRIDGE_READY=0
  for _ in $(seq 1 150); do
    if curl -fs http://127.0.0.1:9333/health >/dev/null 2>&1; then
      BRIDGE_READY=1
      break
    fi
    kill -0 "$BRIDGE_PID" 2>/dev/null || break
    sleep 0.2
  done
  if [ "$BRIDGE_READY" != "1" ]; then
    echo "entrypoint: camoucat bridge did not become healthy" >&2
    kill -TERM "$BRIDGE_PID" 2>/dev/null || true
    wait "$BRIDGE_PID" 2>/dev/null || true
    exit 1
  fi

  # Build the /launch body with python3 reading the environment, so
  # proxy credentials never pass through shell string interpolation.
  PAYLOAD="$(mktemp)"
  chmod 600 "$PAYLOAD"
  START_URL="$START_URL" PROXY_SERVER="$PROXY_SERVER" \
    FINGERPRINT_PLATFORM="${FINGERPRINT_PLATFORM:-}" \
    python3 - "$PAYLOAD" <<'PYEOF'
import json, os, sys
body = {}
os_name = os.environ.get("FINGERPRINT_PLATFORM", "").strip()
if os_name:
    body["os"] = os_name
proxy = os.environ.get("PROXY_SERVER", "").strip()
if proxy:
    body["proxy"] = proxy
start_url = os.environ.get("START_URL", "").strip()
if start_url:
    body["startUrl"] = start_url
with open(sys.argv[1], "w") as handle:
    json.dump(body, handle)
PYEOF

  LAUNCHED=0
  for _ in $(seq 1 10); do
    kill -0 "$BRIDGE_PID" 2>/dev/null || break
    HTTP_CODE="$(curl -s -o /tmp/camoucat-launch.json -w '%{http_code}' \
      -X POST -H 'Content-Type: application/json' \
      --data-binary @"$PAYLOAD" http://127.0.0.1:9333/launch || true)"
    if [ "$HTTP_CODE" = "200" ] || [ "$HTTP_CODE" = "409" ]; then
      LAUNCHED=1
      break
    fi
    sleep 1
  done
  rm -f "$PAYLOAD" /tmp/camoucat-launch.json
  if [ "$LAUNCHED" != "1" ]; then
    echo "entrypoint: camoucat bridge /launch failed" >&2
    kill -TERM "$BRIDGE_PID" 2>/dev/null || true
    wait "$BRIDGE_PID" 2>/dev/null || true
    exit 1
  fi

  BRIDGE_STATUS=0
  wait "$BRIDGE_PID" || BRIDGE_STATUS=$?
  if [ "$BRIDGE_STATUS" -gt 128 ] && kill -0 "$BRIDGE_PID" 2>/dev/null; then
    # TERM/INT interrupted wait after the trap signalled the bridge;
    # reap it and exit with the bridge's own status.
    wait "$BRIDGE_PID" || BRIDGE_STATUS=$?
  fi
  exit "$BRIDGE_STATUS"
fi

ARGS=(
  --no-sandbox
  # Suppress the "unsupported command-line flag: --no-sandbox" infobar.
  --test-type
  --disable-gpu
  # There is no GPU in the container, so WebGL must fall back to
  # SwiftShader; since Chrome 128 that software path is gated behind
  # this flag and getContext('webgl') returns null without it — which
  # also hides the fingerprint engine's spoofed GPU persona entirely
  # (verified: with the flag, UNMASKED_RENDERER_WEBGL reports the
  # seed-derived ANGLE/D3D11 string; without it, WebGL is absent).
  --enable-unsafe-swiftshader
  --user-data-dir=/data
  --remote-debugging-address=0.0.0.0
  --remote-debugging-port=9223
  --remote-allow-origins=*
  --fingerprint="$FINGERPRINT_SEED"
  --fingerprint-platform="${FINGERPRINT_PLATFORM:-windows}"
  --fingerprint-brand="${FINGERPRINT_BRAND:-Chrome}"
  --timezone="$TIMEZONE"
  --lang="$LANG_CODE"
  --accept-lang="$LANG_CODE,${LANG_CODE%%-*}"
  --window-position=0,0
  --window-size="$(echo "$SCREEN" | cut -dx -f1),$(echo "$SCREEN" | cut -dx -f2)"
  --start-maximized
  --no-first-run
  --disable-session-crashed-bubble
  --hide-crash-restore-bubble
  # Keep WebRTC from leaking the server's real IP around the proxy.
  --force-webrtc-ip-handling-policy=disable_non_proxied_udp
)
if [ "$BROWSER_ENGINE" = "clearcote" ]; then
  # Clearcote: canvas farbling is seed-derived and readback-safe
  # (ADR-0020), so canvas spoofing stays on. Its WebGL renderer string
  # is host-anchored, so the persona GPU pair the agent derived
  # from the profile seed is pinned explicitly when provided.
  if [ -n "${GPU_RENDERER:-}" ]; then
    ARGS+=(--fingerprint-gpu-vendor="${GPU_VENDOR:-}" --fingerprint-gpu-renderer="$GPU_RENDERER")
  fi
else
  # The fingerprint engine's canvas spoofing is fatally broken in
  # the pinned build: its noise path never returns (or crashes the
  # renderer) on low-entropy canvas readbacks >= 4x4 px — exactly
  # the solid-fill probes every fingerprint checker, captcha and
  # liveness flow starts with — across getImageData (2D and
  # OffscreenCanvas), willReadFrequently contexts and WebGL
  # readPixels. Disabling only the canvas module restores native
  # readback at 0-2 ms on every path (verified against the pinned
  # binary, entrypoint-equivalent flags; see docs/adr/0019). The
  # accepted cost: canvas and WebGL *render output* are no longer
  # seed-unique (one shared hash per host stack), while WebGL
  # *metadata* and every other spoofed surface stay seed-derived.
  ARGS+=(--disable-spoofing=canvas)
fi
# PROXY_SERVER examples: socks5://user:pass@host:1080  http://user:pass@host:8080
# Chromium cannot do proxy auth, so gost listens on 127.0.0.1:18080
# unauthenticated and forwards to the upstream with credentials.
if [ -n "$PROXY_SERVER" ]; then
  # gost logs go to the container stdout so the gateway /logs
  # endpoint (Docker logs) includes proxy errors, like Cloud's
  # sidecar tail of gost.log. Chromium is exec'd below, so its
  # output is already the container log.
  gost -L http://127.0.0.1:18080 -F "$PROXY_SERVER" &
  for _ in $(seq 1 50); do (echo > /dev/tcp/127.0.0.1/18080) 2>/dev/null && break; sleep 0.2; done
  ARGS+=(--proxy-server="http://127.0.0.1:18080")
fi

# Camera passthrough: Chromium's fake video capture reads a Y4M
# file as the camera. The file is a single-frame slot (header +
# FRAME + exactly one 640x480 I420 frame) that the veltab-camera
# receiver overwrites in place; see docs/adr/0013. The slot path
# is inside the profile data dir, per the fixed contract.
CAMERA_SLOT="/data/camera/cam.y4m"
if [ "$CAMERA_PASSTHROUGH" = "1" ]; then
  ARGS+=(
    --use-fake-device-for-media-stream
    --use-file-for-fake-video-capture="$CAMERA_SLOT"
  )
fi

# Chrome DevTools binds loopback only; relay 9222 -> 127.0.0.1:9223
# so the gateway can reach CDP over the internal Docker network.
python3 /forward.py 9222 127.0.0.1 9223 &

# Load unpacked extensions: the built-in persona shim first (see
# /opt/persona-shim; inert unless the native plugin list is empty),
# then user extensions installed under /data/extensions/*.
EXT_DIRS=""
[ -f /opt/persona-shim/manifest.json ] && EXT_DIRS="/opt/persona-shim"
for d in /data/extensions/*/; do
  [ -f "${d}manifest.json" ] && EXT_DIRS="${EXT_DIRS:+$EXT_DIRS,}${d%/}"
done
[ -n "$EXT_DIRS" ] && ARGS+=(--load-extension="$EXT_DIRS")

if [ "$CAMERA_PASSTHROUGH" = "1" ]; then
  # Start the receiver before Chromium: it pre-creates the slot
  # with a complete placeholder frame (a short slot crashes
  # Chromium's capture process), and Chromium must not start
  # before the slot is on disk at full size.
  mkdir -p /data/camera
  /usr/local/bin/veltab-camera -slot "$CAMERA_SLOT" -addr 0.0.0.0:6902 &
  CAMERA_PID=$!
  for _ in $(seq 1 50); do
    curl -s http://127.0.0.1:6902/healthz >/dev/null 2>&1 && break
    sleep 0.2
  done
  # No exec here: on shutdown the receiver must get SIGTERM first
  # so it resets the slot to the placeholder black frame.
  chrome "${ARGS[@]}" "$START_URL" &
  CHROME_PID=$!
  trap 'kill -TERM "$CHROME_PID" "$CAMERA_PID" 2>/dev/null || true' TERM INT
  wait "$CHROME_PID" || true
  kill -TERM "$CAMERA_PID" 2>/dev/null || true
  wait "$CAMERA_PID" 2>/dev/null || true
  exit 0
fi
exec chrome "${ARGS[@]}" "$START_URL"
