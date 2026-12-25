#!/usr/bin/env bash
# One-click install of a veltab node that joins a cloud deployment
# (NodeLink cloud mode). An admin mints a one-time registration token
# in the cloud console; this script turns it into a running node:
#
#   curl -fsSL https://raw.githubusercontent.com/veltab/veltab/main/deploy/install-node.sh \
#     | bash -s -- --token <REGISTRATION_TOKEN>
#
# Or from a checkout:
#
#   ./deploy/install-node.sh --token <REGISTRATION_TOKEN> \
#     [--name <node-name>] [--api-base https://veltab.app] \
#     [--version 0.0.22] [--dir ~/veltab-node]
#
# Requires Docker with Compose v2. The node's identity lives in the
# data volume under the install directory; re-running this script in
# the same directory reuses the existing registration and never
# overwrites .env.
set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/veltab/veltab"
SERVER_IMAGE="ghcr.io/veltab/veltab"
DEFAULT_API_BASE="https://veltab.app"

TOKEN=""
NODE_NAME=""
API_BASE="$DEFAULT_API_BASE"
VERSION=""
INSTALL_DIR="$HOME/veltab-node"

die() {
  echo "install-node: $*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: install-node.sh --token <REGISTRATION_TOKEN> [options]

  --token <token>     One-time node registration token (required).
  --name <name>       Node name shown in the cloud console
                      (default: unset; the cloud assigns one).
  --api-base <url>    Cloud API base (default: https://veltab.app).
  --version <x.y.z>   Server image version to pin
                      (default: latest release on GHCR).
  --dir <path>        Install directory (default: ~/veltab-node).
  --help              Show this help.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --token) [ $# -ge 2 ] || die "--token needs a value"; TOKEN="$2"; shift 2 ;;
    --name) [ $# -ge 2 ] || die "--name needs a value"; NODE_NAME="$2"; shift 2 ;;
    --api-base) [ $# -ge 2 ] || die "--api-base needs a value"; API_BASE="$2"; shift 2 ;;
    --version) [ $# -ge 2 ] || die "--version needs a value"; VERSION="$2"; shift 2 ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; INSTALL_DIR="$2"; shift 2 ;;
    --help | -h) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

[ -n "$TOKEN" ] || { usage >&2; die "--token is required (mint one in the cloud console: Add node)."; }

command -v docker >/dev/null 2>&1 || die "docker is required: https://docs.docker.com/get-docker/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required ('docker compose version' failed)."
command -v curl >/dev/null 2>&1 || die "curl is required."

# Poll the node's loopback status endpoint until the cloud link is up.
# Prints the node id on success; returns non-zero on timeout.
poll_until_connected() {
  local attempt body node_id
  for attempt in $(seq 1 45); do
    body="$(curl -fsS --max-time 3 http://127.0.0.1:8080/v1/node/status 2>/dev/null || true)"
    if printf '%s' "$body" | grep -q '"connected":true'; then
      node_id="$(printf '%s' "$body" | sed -n 's/.*"nodeId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
      printf '%s' "$node_id"
      return 0
    fi
    sleep 2
  done
  return 1
}

report_logs_hint() {
  echo "  logs:   docker compose -f \"$INSTALL_DIR/docker-compose.yml\" logs -f"
  echo "  status: http://127.0.0.1:8080/v1/node/status"
}

# --- Existing install: reuse, never re-register or clobber. --------
if [ -f "$INSTALL_DIR/.env" ]; then
  if grep -q '^CLOUD_REGISTRATION_TOKEN=.\+' "$INSTALL_DIR/.env"; then
    echo "A cloud node is already installed in $INSTALL_DIR."
    echo "Its registration and .env are left untouched; starting it as-is."
    (cd "$INSTALL_DIR" && docker compose up -d)
    if NODE_ID="$(poll_until_connected)"; then
      echo "Node is connected to the cloud as $NODE_ID."
    else
      echo "Node started but has not connected to the cloud yet." >&2
      report_logs_hint >&2
      exit 1
    fi
    exit 0
  fi
  die "$INSTALL_DIR/.env exists but holds no cloud registration token; refusing to overwrite it. Choose another --dir."
fi

# --- Resolve the version to pin. ------------------------------------
resolve_latest_version() {
  local token_json access_token tags
  token_json="$(curl -fsSL "https://ghcr.io/token?scope=repository:veltab/veltab:pull")" || return 1
  access_token="$(printf '%s' "$token_json" | sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
  [ -n "$access_token" ] || return 1
  tags="$(curl -fsSL -H "Authorization: Bearer $access_token" "https://ghcr.io/v2/veltab/veltab/tags/list")" || return 1
  printf '%s' "$tags" \
    | grep -oE '"[0-9]+\.[0-9]+\.[0-9]+"' \
    | tr -d '"' \
    | sort -t. -k1,1n -k2,2n -k3,3n \
    | tail -n 1
}

VERSION="${VERSION#v}"
if [ -z "$VERSION" ]; then
  VERSION="$(resolve_latest_version)" || die "could not resolve the latest release from GHCR; pass --version explicitly."
  [ -n "$VERSION" ] || die "could not resolve the latest release from GHCR; pass --version explicitly."
fi
case "$VERSION" in
  [0-9]*.[0-9]*.[0-9]*) : ;;
  *) die "invalid --version '$VERSION' (expected x.y.z)" ;;
esac
API_BASE="${API_BASE%/}"

# --- Fetch the compose file for that version and pin the image. -----
mkdir -p "$INSTALL_DIR"
SCRIPT_DIR=""
if [ -f "${BASH_SOURCE[0]:-}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/docker-compose.yml" ]; then
  cp "$SCRIPT_DIR/docker-compose.yml" "$INSTALL_DIR/docker-compose.yml"
else
  curl -fsSL "$REPO_RAW/v$VERSION/deploy/docker-compose.yml" -o "$INSTALL_DIR/docker-compose.yml" \
    || die "could not download docker-compose.yml for v$VERSION from $REPO_RAW."
fi
# Pin the exact server image tag (the template floats on :latest).
# The pattern cannot match the veltab-browser lines: it requires ':'
# immediately after the image name.
sed "s|${SERVER_IMAGE}:[A-Za-z0-9._-]*|${SERVER_IMAGE}:${VERSION}|g" \
  "$INSTALL_DIR/docker-compose.yml" > "$INSTALL_DIR/docker-compose.yml.tmp"
mv "$INSTALL_DIR/docker-compose.yml.tmp" "$INSTALL_DIR/docker-compose.yml"
grep -q "${SERVER_IMAGE}:${VERSION}" "$INSTALL_DIR/docker-compose.yml" \
  || die "failed to pin ${SERVER_IMAGE}:${VERSION} in docker-compose.yml."

# --- Write .env (exactly the cloud-node key set). -------------------
ADMIN_PASSWORD="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
API_KEY="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
cat > "$INSTALL_DIR/.env" <<EOF
CLOUD_REGISTRATION_TOKEN=$TOKEN
CLOUD_NODE_NAME=$NODE_NAME
CLOUD_API_BASE=$API_BASE
ADMIN_PASSWORD=$ADMIN_PASSWORD
API_KEY=$API_KEY
EOF
chmod 600 "$INSTALL_DIR/.env"

# --- Bring the node up and wait for the cloud link. -----------------
(cd "$INSTALL_DIR" && docker compose pull && docker compose up -d)

if NODE_ID="$(poll_until_connected)"; then
  cat <<EOF

Node installed and connected to the cloud.
  node id:  $NODE_ID
  version:  $VERSION (image ${SERVER_IMAGE}:${VERSION})
  api base: $API_BASE
  dir:      $INSTALL_DIR
  status:   http://127.0.0.1:8080/v1/node/status
  logs:     docker compose -f "$INSTALL_DIR/docker-compose.yml" logs -f

Save these credentials now. They live only in $INSTALL_DIR/.env
(mode 600) and are not shown again:
  local admin password: $ADMIN_PASSWORD
  local API key:        $API_KEY
EOF
else
  echo "The node container is up but has not connected to the cloud within 90 seconds." >&2
  echo "Most common cause: the registration token was already used or has expired — mint a fresh one and re-run in a new --dir." >&2
  (cd "$INSTALL_DIR" && docker compose logs --tail=20 veltab) >&2 || true
  report_logs_hint >&2
  exit 1
fi
