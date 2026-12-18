#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
command -v docker >/dev/null || { echo "Docker is required"; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker daemon is not running"; exit 1; }
if [ ! -f .env ]; then
  umask 077
  {
    echo "ADMIN_PASSWORD=$(openssl rand -base64 24)"
    echo "API_KEY=$(openssl rand -base64 32)"
    echo "VELTAB_BIND=127.0.0.1"
    echo "BROWSER_IMAGE=veltab-browser:adryfish-latest"
  } > .env
  echo "Generated .env with random credentials (keep it secret)."
fi
docker compose --profile build-only build
docker compose up -d
echo "Veltab is up on http://127.0.0.1:8080 (loopback only)."
echo "Front it with Cloudflare Tunnel, Tailscale Serve, or an SSH tunnel."
