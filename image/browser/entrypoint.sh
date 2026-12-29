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

# Red line (both engines): the fingerprint environment owns font
# configuration; a caller-preset FONTCONFIG_FILE silently zeroes
# the measurable font surface. Never inherit one into any
# browser, bridge or sidecar process; the firefox bridge also
# enforces this in its own process.
if [ -n "${FONTCONFIG_FILE:-}" ]; then
  unset FONTCONFIG_FILE
  echo "entrypoint: FONTCONFIG_FILE was set in env; unsetting (font red line)" >&2
fi

# Clear the restore flag BEFORE the sidecar can accept a /skip or
# /restore: the control plane posts as soon as the sidecar answers
# health, and a flag written before a later clear would be deleted
# again, leaving the hold below to run out its full timeout even
# though the restore already happened (measured: +180s on a start).
rm -f /tmp/restore-done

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
# The flag was already cleared before the sidecar started (above),
# so a post that landed during the health wait still counts.
if [ "${RESTORE_HOLD:-}" = "1" ]; then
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
# never prompt, auto-accept multiple downloads. PDFs are NOT
# forced external: plugins.always_open_pdf_externally disables
# the built-in PDF viewer, which empties navigator.plugins — a
# headless/automation tell that gets logins rejected (the launch
# normalization below strips the key from existing profiles).
# Camera passthrough pre-allows the fake device so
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
pointer:
  # New key in server 1.5.x, default false; pinned so clients are
  # never forced into direct-drive relative mouse (game mode).
  game_mode: false
server:
  # New key in server 1.5.x, default false; pinned so the kasm
  # server configuration stays owned by this generated file —
  # environment variables must not override it (the 1.4.0 server
  # had no such override path at all).
  allow_environment_variables_to_override_config_settings: false
security:
  brute_force_protection:
    # The gateway is the auth boundary and injects Basic Auth on
    # every proxied request; Kasm's own blacklist would otherwise
    # lock out the shared loopback/gateway address after a few
    # unauthenticated asset requests. 0 disables it (the key and
    # its -BlacklistThreshold mapping are unchanged in 1.5.2).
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

# Chromium's version probe (used for --fingerprint-brand-version
# in the Chromium path below) spawns the full browser binary once;
# on a small instance that is ~1s of serial time in front of the
# launch. Run it in the background across the KasmVNC start below
# and collect the result where the Chromium path reads it.
VERSION_PROBE_PID=""
if [ "$BROWSER_ENGINE" = "chromium" ]; then
  rm -f /tmp/browser-version.txt
  ( chrome --version 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+){3}' | head -n 1 \
      > /tmp/browser-version.txt ) &
  VERSION_PROBE_PID=$!
fi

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
# The browser needs only the X socket to launch. The Kasm web
# listener on 6901 is not on the CDP path — its readiness belongs
# to the image healthcheck and the gateway's watch retries, and
# gating the launch on it added its full init time to every start.
for _ in $(seq 1 75); do
  [ -S /tmp/.X11-unix/X99 ] && break
  sleep 0.2
done

if [ "$BROWSER_ENGINE" = "firefox" ]; then
  # Firefox runs through the standalone Node bridge; nothing below
  # the Chromium ARGS section applies. The bridge owns the identity
  # blob, proxy auth (Firefox does it natively, so no gost shim)
  # and the browser lifecycle.
  # FONTCONFIG_FILE was already unset at the top of this script
  # (font red line, both engines).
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

# Every version-class fingerprint value derives from the binary
# itself: read the real version and pin it as the brand version.
# The engine's seed-drawn UA-CH full version never matched the
# binary (measured: binary 150.0.7871.186, UA-CH 150.0.7871.125),
# and a hardcoded table would drift the same way on every engine
# bump. An unreadable version leaves the flag unset rather than
# blocking the launch; the selfcheck's version-triad assertion
# flags the drift if it ever reappears.
# The probe itself ran in the background across the KasmVNC start
# (see above); this only collects its output.
if [ -n "$VERSION_PROBE_PID" ]; then
  wait "$VERSION_PROBE_PID" || true
fi
BROWSER_VERSION="$(cat /tmp/browser-version.txt 2>/dev/null || true)"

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
  # Containers get a 64 MiB /dev/shm (Docker default; the cloud
  # container runtime is the same), but Chromium puts its shared
  # memory files there and treats an allocation failure as fatal:
  # on shared-memory-heavy pages (Google Maps is the measured case)
  # the file growth hits ENOSPC and the renderer dies on the spot
  # with a SIGTRAP CHECK failure — the tab shows Aw Snap within
  # seconds, every time. This flag moves Chromium's shared memory
  # to /tmp on the container disk, where the space actually is.
  --disable-dev-shm-usage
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
  # Pin the engine's reported screen to the framebuffer geometry
  # (ADR-0056): unpinned, the persona draw reports its own seed
  # screen (e.g. 1600x900) while the window and the KasmVNC
  # framebuffer run at $SCREEN — a page could read a screen
  # smaller than its own viewport (innerWidth > screen.width),
  # a geometry no real machine produces. The override flags take
  # priority over the persona draw, and deriving them from the
  # same SCREEN_W/SCREEN_H the framebuffer is built from makes
  # screen == display by construction. availHeight reserves the
  # 40px Windows taskbar the persona pool models.
  --fingerprint-screen-width="$SCREEN_W"
  --fingerprint-screen-height="$SCREEN_H"
  --fingerprint-avail-width="$SCREEN_W"
  --fingerprint-avail-height="$((SCREEN_H - 40))"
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
if [ -n "$BROWSER_VERSION" ]; then
  ARGS+=(--fingerprint-brand-version="$BROWSER_VERSION")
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

# GPU capability replay: the persona's capability caps (GPU_CAPS,
# derived with the GPU strings by the control plane) have no
# engine flag, so they are replayed by a small generated extension
# in the same MAIN-world shape as the persona shim: it answers the
# capability getParameter queries with the persona's pinned values
# and passes everything else (including the UNMASKED vendor /
# renderer queries the engine flags own) through to the native
# implementation. Without it the page reads the software
# renderer's ceilings (maxTextureSize 8192) under a real card's
# name. A malformed GPU_CAPS skips generation instead of breaking
# the launch; the selfcheck's webgl pair check flags the absence.
GPU_CAPS_DIR="$HOME/veltab-gpu-caps"
rm -rf "$GPU_CAPS_DIR"
if [ -n "${GPU_CAPS:-}" ]; then
  GPU_CAPS="$GPU_CAPS" GPU_CAPS_DIR="$GPU_CAPS_DIR" python3 - <<'PYEOF' \
    || echo "entrypoint: GPU_CAPS unusable; capability replay skipped" >&2
import json, os
caps = json.loads(os.environ["GPU_CAPS"])
keys = [
    "maxTextureSize", "maxCubeMapTextureSize", "maxRenderbufferSize",
    "maxViewportWidth", "maxViewportHeight", "maxVertexAttribs",
    "maxFragmentUniformVectors", "maxVertexUniformVectors",
    "maxVaryingVectors", "maxCombinedTextureImageUnits",
    "maxTextureImageUnits", "maxVertexTextureImageUnits",
    "maxAnisotropy",
]
if not isinstance(caps, dict) or any(
    not isinstance(caps.get(key), (int, float)) for key in keys
):
    raise ValueError("GPU_CAPS is not a complete caps object")
caps = {key: caps[key] for key in keys}
target = os.environ["GPU_CAPS_DIR"]
os.makedirs(target, exist_ok=True)
manifest = {
    "manifest_version": 3,
    "name": "Veltab GPU Persona",
    "version": "1.0.0",
    "description": "Generated per profile at container start: "
    "replays the GPU persona capability caps.",
    "content_scripts": [
        {
            "matches": ["<all_urls>"],
            "js": ["caps.js"],
            "run_at": "document_start",
            "all_frames": True,
            "world": "MAIN",
        }
    ],
}
with open(os.path.join(target, "manifest.json"), "w") as handle:
    json.dump(manifest, handle)
script = """// Generated per profile by the entrypoint: replays the GPU
// persona's capability caps so getParameter agrees with the
// pinned vendor/renderer strings. Any failure leaves the page
// exactly as the native implementation reports it.
(() => {
  "use strict";
  try {
    const CAPS = %s;
    const BY_PNAME = new Map([
      [3379, "maxTextureSize"],
      [34076, "maxCubeMapTextureSize"],
      [34024, "maxRenderbufferSize"],
      [34921, "maxVertexAttribs"],
      [36349, "maxFragmentUniformVectors"],
      [36347, "maxVertexUniformVectors"],
      [36348, "maxVaryingVectors"],
      [35661, "maxCombinedTextureImageUnits"],
      [34930, "maxTextureImageUnits"],
      [35660, "maxVertexTextureImageUnits"],
      [34047, "maxAnisotropy"],
    ]);
    const patch = (proto) => {
      if (!proto || typeof proto.getParameter !== "function") return;
      const native = proto.getParameter;
      proto.getParameter = function (pname) {
        if (pname === 3386) {
          return new Int32Array(
            [CAPS.maxViewportWidth, CAPS.maxViewportHeight]);
        }
        const key = BY_PNAME.get(pname);
        if (key) return CAPS[key];
        return native.apply(this, arguments);
      };
    };
    if (typeof WebGLRenderingContext !== "undefined") {
      patch(WebGLRenderingContext.prototype);
    }
    if (typeof WebGL2RenderingContext !== "undefined") {
      patch(WebGL2RenderingContext.prototype);
    }
  } catch {
    // A replay failure must never break the page.
  }
})();
""" % json.dumps(caps)
with open(os.path.join(target, "caps.js"), "w") as handle:
    handle.write(script)
PYEOF
fi

# Load unpacked extensions: the built-in persona shim first (see
# /opt/persona-shim; inert unless the native plugin list is empty),
# then the generated GPU capability replay, then user extensions
# installed under /data/extensions/*.
EXT_DIRS=""
[ -f /opt/persona-shim/manifest.json ] && EXT_DIRS="/opt/persona-shim"
[ -f "$GPU_CAPS_DIR/manifest.json" ] && EXT_DIRS="${EXT_DIRS:+$EXT_DIRS,}$GPU_CAPS_DIR"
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

# Normalize the persisted Preferences before launch. Two fixes:
#
# 1. Window placement, the Chromium counterpart of the Firefox
# xulstore seed above. Chromium stores the last session's window
# bounds in Default/Preferences (browser.window_placement) and
# restores them on the next launch, where the restored bounds
# win over the --window-position / --window-size /
# --start-maximized flags: a profile whose earlier session ran
# at the persona screen size reopens at those old bounds,
# floating on the bigger desktop, instead of filling it.
# Rewriting the placement to the full desktop with
# maximized=true keeps the persisted state correct, but is not
# sufficient on its own: the engine sizes its initial window to
# the persona's available screen at creation time regardless of
# this file, so BrowserService also enforces the maximized
# window over CDP once the browser is ready (see
# packages/browser/src/window.ts). Placement is display state,
# not fingerprint — the persona screen values are untouched. A
# Preferences without a placement object (fresh profile) needs
# no rewrite here.
#
# 2. Strip plugins.always_open_pdf_externally. Older images
# pre-wrote it into every profile; it disables the built-in
# PDF viewer, leaving navigator.plugins empty and
# pdfViewerEnabled=false — a headless/automation tell that
# login risk checks (Google's, among others) reject on.
# Removing the key restores the stock plugin list on the next
# launch. Every other key is preserved exactly.
#
# A missing or unparseable Preferences is skipped silently.
# No Chromium of this profile can be running yet, so writing
# the file here is safe.
SCREEN_W="$SCREEN_W" SCREEN_H="$SCREEN_H" \
  CHROME_PROFILE_DIR="/data/Default" python3 - <<'PYEOF'
import json, os

path = os.path.join(os.environ["CHROME_PROFILE_DIR"], "Preferences")
try:
    with open(path) as handle:
        prefs = json.load(handle)
except (OSError, ValueError):
    prefs = None
changed = False
if isinstance(prefs, dict):
    browser = prefs.get("browser")
    if isinstance(browser, dict):
        placement = browser.get("window_placement")
        if isinstance(placement, dict):
            width = int(os.environ["SCREEN_W"])
            height = int(os.environ["SCREEN_H"])
            placement.update({
                "left": 0,
                "top": 0,
                "right": width,
                "bottom": height,
                "maximized": True,
                "work_area_left": 0,
                "work_area_top": 0,
                "work_area_right": width,
                "work_area_bottom": height,
            })
            changed = True
    plugins = prefs.get("plugins")
    if isinstance(plugins, dict) and \
            "always_open_pdf_externally" in plugins:
        del plugins["always_open_pdf_externally"]
        changed = True
if changed:
    tmp = path + ".tmp"
    with open(tmp, "w") as handle:
        json.dump(prefs, handle)
    os.replace(tmp, path)
PYEOF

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
