#!/bin/bash
set -euo pipefail

# Re-exec as the unprivileged user after fixing volume ownership.
if [ "$(id -u)" = "0" ]; then
  chown -R chrome:chrome /data
  exec gosu chrome "$0" "$@"
fi

: "${FINGERPRINT_SEED:?set FINGERPRINT_SEED to a fixed 32-bit integer per profile}"
SCREEN="${SCREEN:-1920x1080x24}"
TIMEZONE="${TIMEZONE:-America/New_York}"
LANG_CODE="${LANG_CODE:-en-US}"
PROXY_SERVER="${PROXY_SERVER:-}"
START_URL="${START_URL:-about:blank}"
export TZ="$TIMEZONE" LANG="C.UTF-8" DISPLAY=:99

# Downloads must land in /data/Downloads: that is what
# veltab_downloads lists and what the profile volume persists.
# Chrome's default is $HOME/Downloads (/home/chrome/Downloads,
# ephemeral and invisible to the gateway), so point the profile
# prefs at /data/Downloads, never prompt, and open PDFs
# externally so they download instead of rendering in a viewer.
# (Same fix as the Cloud browser image.)
mkdir -p /data/Downloads /data/Default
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
tmp = path + ".tmp"
with open(tmp, "w") as handle:
    json.dump(prefs, handle)
os.replace(tmp, path)
PYEOF
# Belt and braces: anything still resolving ~/Downloads (other
# tools, a prefs reset) lands in the same persisted directory.
if [ -d "$HOME/Downloads" ] && [ ! -L "$HOME/Downloads" ]; then
  rmdir "$HOME/Downloads" 2>/dev/null || true
fi
ln -sfn /data/Downloads "$HOME/Downloads"

rm -f /tmp/.X99-lock
Xvfb :99 -screen 0 "$SCREEN" -nolisten tcp &
for _ in $(seq 1 50); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.2; done
openbox >/dev/null 2>&1 &

# Human takeover channel: VNC on localhost only, exposed via noVNC/websockify.
# No VNC password: container ports are never published, and the gateway
# authorizes every takeover connection with a signed, expiring,
# profile- and mode-scoped token before proxying to websockify. The
# gateway is the auth boundary (CDP on the same internal network has
# no password either), so a VNC password would only end up plaintext
# in takeover URLs.
x11vnc -display :99 -nopw -listen 127.0.0.1 -forever -shared -bg -quiet
# View-only VNC for watching automation without disturbing it (server-side
# enforced: -viewonly drops all input).
x11vnc -display :99 -nopw -listen 127.0.0.1 -rfbport 5901 -viewonly -forever -shared -bg -quiet
PYTHONPATH=/opt/websockify python3 -m websockify --web=/usr/share/novnc 6080 127.0.0.1:5900 >/dev/null 2>&1 &
PYTHONPATH=/opt/websockify python3 -m websockify 6081 127.0.0.1:5901 >/dev/null 2>&1 &

ARGS=(
  --no-sandbox
  # Suppress the "unsupported command-line flag: --no-sandbox" infobar.
  --test-type
  --disable-dev-shm-usage
  --disable-gpu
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

# Chrome DevTools binds loopback only; relay 9222 -> 127.0.0.1:9223
# so the gateway can reach CDP over the internal Docker network.
python3 /forward.py 9222 127.0.0.1 9223 &

# Load unpacked extensions installed under /data/extensions/*.
EXT_DIRS=""
for d in /data/extensions/*/; do
  [ -f "${d}manifest.json" ] && EXT_DIRS="${EXT_DIRS:+$EXT_DIRS,}${d%/}"
done
[ -n "$EXT_DIRS" ] && ARGS+=(--load-extension="$EXT_DIRS")
exec chrome "${ARGS[@]}" "$START_URL"
