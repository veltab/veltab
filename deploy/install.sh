#!/usr/bin/env bash
# Zero-config self-host install: generate .env, pull the images,
# start. Requires Docker with Compose v2.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required: https://docs.docker.com/get-docker/" >&2
  exit 1
fi

if [ ! -f .env ]; then
  ADMIN_PASSWORD="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  API_KEY="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  cat > .env <<EOF
ADMIN_PASSWORD=$ADMIN_PASSWORD
API_KEY=$API_KEY
EOF
  chmod 600 .env
  echo "generated .env (admin password + API key); keep it safe."
  echo "console: http://127.0.0.1:8080 — user admin, password above."
fi

docker compose -f docker-compose.yml pull --quiet || true
docker compose -f docker-compose.yml up -d
echo "veltab is up."
