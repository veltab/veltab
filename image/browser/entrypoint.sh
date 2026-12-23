#!/bin/bash
set -euo pipefail

# One container = one profile (ADR-0032). Engines: chromium |
# firefox (public names only, ADR-0031).

# Re-exec as the unprivileged user after fixing volume ownership.
if [ "$(id -u)" = "0" ]; then
  chown -R chrome:chrome /data
  exec gosu chrome "$0" "$@"
fi

BROWSER_ENGINE="${BROWSER_ENGINE:-chromium}"
case "$BROWSER_ENGINE" in
  chromium|firefox) ;;
  *) echo "entrypoint: unknown BROWSER_ENGINE $BROWSER_ENGINE (expected chromium or firefox)" >&2; exit 1 ;;
esac
if [ "$BROWSER_ENGINE" = "chromium" ]; then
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

# Profile-data sidecar (contract: packages/contract guest.ts):
# /data in/out on 9777, the CDP relay on 9222, the camera ingest on
# 6902. One process for every variant; SNAPSHOT_TOKEN guards it.
node /opt/sidecar/sidecar.mjs >>/tmp/sidecar.log 2>&1 &
SIDECAR_PID=$!
trap 'kill -TERM "$SIDECAR_PID" 2>/dev/null || true' TERM INT
for _ in $(seq 1 75); do
  curl -fs http://127.0.0.1:9777/health >/dev/null 2>&1 && break
  kill -0 "$SIDECAR_PID" 2>/dev/null || {
    echo "entrypoint: sidecar died at startup" >&2
    tail -20 /tmp/sidecar.log >&2 || true
    exit 1
  }
  sleep 0.2
done

# Ephemeral-disk runtimes restore /data before the browser may
# touch it: the control plane POSTs the snapshot to the sidecar
# (which writes /tmp/restore-done), or /skip when nothing exists.
if [ "${RESTORE_HOLD:-}" = "1" ]; then
  rm -f /tmp/restore-done
  for _ in $(seq 1 900); do [ -f /tmp/restore-done ] && break; sleep 0.2; done
fi

# Downloads must land in /data/Downloads: that is what the
# downloads tools list and what snapshots persist. One python3
# invocation writes the Chromium prefs and the KasmVNC config (a
# second interpreter start costs real time on small instances).
mkdir -p /data/Downloads
SCREEN_W="$(echo "$SCREEN" | cut -dx -f1)"
SCREEN_H="$(echo "$SCREEN" | cut -dx -f2 | cut -dx -f1)"
QUALITY_TIER="${QUALITY_TIER:-clear}"
case "$QUALITY_TIER" in smooth|clear) ;; *) QUALITY_TIER=clear ;; esac
if [ -z "${VNC_PASSWORD:-}" ]; then
  VNC_PASSWORD="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
fi
export VNC_PASSWORD
mkdir -p /data/Default "$HOME/.vnc"
python3 - <<PYEOF
import hashlib, json, os

# Chromium profile prefs: persist downloads into /data/Downloads,
# never prompt, open PDFs externally, auto-accept multiple
# downloads. Camera passthrough pre-allows the fake device so
# sites do not block on a permission prompt (only written in that
# mode; otherwise prefs are exactly as before).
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
if os.environ.get("CAMERA_PASSTHROUGH") == "1":
    profile["default_content_setting_values"]["media_stream_camera"] = 1
tmp = path + ".tmp"
with open(tmp, "w") as handle:
    json.dump(prefs, handle)
os.replace(tmp, path)

# KasmVNC config: the mode split lives in two users of
# ~/.kasmpasswd (written below): veltab (control, $VNC_PASSWORD)
# and veltab-view (watch, derived sha256 prefix — the gateway
# derives it identically). Quality tiers are enforced server-side:
# smooth caps frame rate/quality with client override disabled;
# clear allows client override within a native-resolution ceiling.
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

# Belt and braces: anything still resolving ~/Downloads lands in
# the same persisted directory.
if [ -d "$HOME/Downloads" ] && [ ! -L "$HOME/Downloads" ]; then
  rmdir "$HOME/Downloads" 2>/dev/null || true
fi
ln -sfn /data/Downloads "$HOME/Downloads"

rm -f /tmp/.X99-lock
rm -rf /tmp/.X11-unix/X99

WATCH_PASSWORD="$(cat "$HOME/.vnc/watch-password")"
rm -f "$HOME/.kasmpasswd"
printf '%s\n%s\n' "$VNC_PASSWORD" "$VNC_PASSWORD" \
  | kasmvncpasswd -u veltab -w -r "$HOME/.kasmpasswd"
printf '%s\n%s\n' "$WATCH_PASSWORD" "$WATCH_PASSWORD" \
  | kasmvncpasswd -u veltab-view -r "$HOME/.kasmpasswd"
chmod 600 "$HOME/.kasmpasswd"
# KasmVNC binds 0.0.0.0: runtimes reach it through their port
# forwarder (container ports are never published; the gateway
# authorizes with a signed token and injects Basic Auth itself).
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

if [ "$BROWSER_ENGINE" = "firefox" ]; then
  # Firefox runs through the standalone Node bridge; nothing below
  # the Chromium ARGS section applies. The bridge owns the identity
  # blob, proxy auth (Firefox does it natively, so no gost shim)
  # and the browser lifecycle.
  if [ -n "${FONTCONFIG_FILE:-}" ]; then
    # Red line: the engine generates its own per-launch
    # FONTCONFIG_FILE; a caller-preset one silently zeroes the
    # measurable font surface. Never inherit one. The bridge also
    # enforces this.
    unset FONTCONFIG_FILE
    echo "entrypoint: FONTCONFIG_FILE was set in env; unsetting (font red line)" >&2
  fi
  export CAMOUCAT_TELEMETRY=0
  export BRIDGE_DATA_DIR="${BRIDGE_DATA_DIR:-/data}"
  # Same stale-lock class as the Chromium singleton files (cleaned
  # before the Chromium launch below): the bridge removes
  # Firefox's lock files when a context closes in-process
  # (bridge.mjs closeContext), but a destroyed container never
  # runs that cleanup, so locks left in the persisted profile dir
  # by the previous container can block this container's first
  # launch. No Firefox of this profile can be running yet, so
  # removing them is safe. The profile dir is
  # BRIDGE_DATA_DIR/firefox-profile (see bridge.mjs).
  rm -f "${BRIDGE_DATA_DIR}/firefox-profile/lock" \
    "${BRIDGE_DATA_DIR}/firefox-profile/.parentlock" \
    "${BRIDGE_DATA_DIR}/firefox-profile/parent.lock"
  # Seed the main window geometry, the Firefox counterpart of the
  # Chromium launch flags below (--window-position=0,0
  # --window-size=<SCREEN> --start-maximized): without it Firefox
  # restores whatever xulstore.json last recorded (a fresh profile
  # defaults to a 1280x805 unmaximized window offset by -8,-8) and
  # floats in the top-left of the desktop. Firefox reads this file
  # once at startup and no Firefox of this profile is running yet,
  # so writing it here is safe; an existing file (e.g. restored
  # from a snapshot) is merged, keeping every other entry, and
  # re-seeding on each launch keeps the geometry deterministic.
  SCREEN_W="$SCREEN_W" SCREEN_H="$SCREEN_H" \
    BRIDGE_DATA_DIR="$BRIDGE_DATA_DIR" python3 - <<'PYEOF'
import json, os
profile_dir = os.path.join(
    os.environ["BRIDGE_DATA_DIR"], "firefox-profile")
os.makedirs(profile_dir, exist_ok=True)
path = os.path.join(profile_dir, "xulstore.json")
try:
    with open(path) as handle:
        store = json.load(handle)
    if not isinstance(store, dict):
        store = {}
except (OSError, ValueError):
    store = {}
page_key = "chrome://browser/content/browser.xhtml"
page = store.get(page_key)
if not isinstance(page, dict):
    page = {}
    store[page_key] = page
page["main-window"] = {
    "screenX": "0",
    "screenY": "0",
    "width": os.environ["SCREEN_W"],
    "height": os.environ["SCREEN_H"],
    "sizemode": "maximized",
}
with open(path, "w") as handle:
    json.dump(store, handle)
PYEOF
  export CAMOUCAT_EXE="${CAMOUCAT_EXE:-/opt/camoucat/camoucat}"
  export TIMEZONE LANG_CODE
  if [ "$CAMERA_PASSTHROUGH" = "1" ]; then
    echo "entrypoint: CAMERA_PASSTHROUGH=1 is ignored for firefox (camera passthrough not supported yet)" >&2
  fi

  node /opt/bridge/bridge.mjs >>/tmp/sidecar.log 2>&1 &
  BRIDGE_PID=$!
  trap 'kill -TERM "$BRIDGE_PID" "$SIDECAR_PID" 2>/dev/null || true' TERM INT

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
    echo "entrypoint: firefox bridge did not become healthy" >&2
    kill -TERM "$BRIDGE_PID" "$SIDECAR_PID" 2>/dev/null || true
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
    HTTP_CODE="$(curl -s -o /tmp/launch.json -w '%{http_code}' \
      -X POST -H 'Content-Type: application/json' \
      --data-binary @"$PAYLOAD" http://127.0.0.1:9333/launch || true)"
    if [ "$HTTP_CODE" = "200" ] || [ "$HTTP_CODE" = "409" ]; then
      LAUNCHED=1
      break
    fi
    sleep 1
  done
  rm -f "$PAYLOAD" /tmp/launch.json
  if [ "$LAUNCHED" != "1" ]; then
    echo "entrypoint: firefox bridge /launch failed" >&2
    kill -TERM "$BRIDGE_PID" "$SIDECAR_PID" 2>/dev/null || true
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
  kill -TERM "$SIDECAR_PID" 2>/dev/null || true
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
if [ -n "${GPU_RENDERER:-}" ]; then
  # The WebGL renderer string is host-anchored, so the persona GPU
  # pair derived from the profile seed is pinned explicitly.
  ARGS+=(--fingerprint-gpu-vendor="${GPU_VENDOR:-}" --fingerprint-gpu-renderer="$GPU_RENDERER")
fi
# PROXY_SERVER examples: socks5://user:pass@host:1080  http://user:pass@host:8080
# Chromium cannot do proxy auth, so gost listens on 127.0.0.1:18080
# unauthenticated and forwards to the upstream with credentials.
if [ -n "$PROXY_SERVER" ]; then
  gost -L http://127.0.0.1:18080 -F "$PROXY_SERVER" >>/tmp/gost.log 2>&1 &
  for _ in $(seq 1 50); do (echo > /dev/tcp/127.0.0.1/18080) 2>/dev/null && break; sleep 0.2; done
  ARGS+=(--proxy-server="http://127.0.0.1:18080")
fi

# Camera passthrough: Chromium's fake video capture reads the Y4M
# slot the sidecar's camera receiver feeds (port 6902). The sidecar
# pre-created the slot with a complete placeholder frame before
# Chromium starts (a short slot crashes the capture process).
CAMERA_SLOT="/data/camera/cam.y4m"
if [ "$CAMERA_PASSTHROUGH" = "1" ]; then
  ARGS+=(
    --use-fake-device-for-media-stream
    --use-file-for-fake-video-capture="$CAMERA_SLOT"
  )
  for _ in $(seq 1 50); do
    curl -fs http://127.0.0.1:6902/healthz >/dev/null 2>&1 && break
    sleep 0.2
  done
fi

# Load unpacked extensions: the built-in persona shim first (see
# /opt/persona-shim; inert unless the native plugin list is empty),
# then user extensions installed under /data/extensions/*.
EXT_DIRS=""
[ -f /opt/persona-shim/manifest.json ] && EXT_DIRS="/opt/persona-shim"
for d in /data/extensions/*/; do
  [ -f "${d}manifest.json" ] && EXT_DIRS="${EXT_DIRS:+$EXT_DIRS,}${d%/}"
done
[ -n "$EXT_DIRS" ] && ARGS+=(--load-extension="$EXT_DIRS")

# Drop the previous container's Chromium singleton files. They
# live in the user-data dir (/data), so they survive on the
# persisted volume across container recreates, and every recreate
# gets a fresh hostname: Chromium reads SingletonLock's
# "<old-hostname>-<pid>" target, concludes the profile is in use
# by another Chromium process on another computer, and refuses
# to start — the session never becomes ready and the watchdog
# health-restarts it forever. Removing them here is safe: one
# container per profile volume, and no Chromium of this profile
# can be running yet at this point. This runs after the
# RESTORE_HOLD restore near the top of the script, so restored
# data cannot reintroduce them.
rm -f /data/SingletonLock /data/SingletonCookie /data/SingletonSocket

# The browser must never be PID 1 (no exec): the control plane
# closes it gracefully (CDP Browser.close) and only then asks the
# sidecar for the stop-time snapshot. With the browser as PID 1 its
# exit ends the whole container — sidecar included — and that
# snapshot can never be taken (cloud stop silently lost profile
# data). Run the browser as a child instead: when it exits, the
# sidecar stays up until the control plane has captured the
# snapshot and destroys the container. A platform SIGTERM reaches
# both processes through the trap (which also preserves the camera
# receiver's TERM-on-shutdown ordering).
chrome "${ARGS[@]}" "$START_URL" &
CHROME_PID=$!
trap 'kill -TERM "$CHROME_PID" "$SIDECAR_PID" 2>/dev/null || true' TERM INT
wait "$CHROME_PID" || true
wait "$SIDECAR_PID" 2>/dev/null || true
