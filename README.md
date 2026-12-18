# Veltab

[![CI](https://github.com/veltab/veltab/actions/workflows/ci.yml/badge.svg)](https://github.com/veltab/veltab/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/veltab/veltab?filter=v*)](https://github.com/veltab/veltab/releases)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)


**Every tab, a world apart. 一页一世界，彼此零关联。**

Remote fingerprint browsers, open source: persistent profiles run
on your server, AI agents operate them over MCP/CDP, humans watch
(view-only) or take control with an explicit lease.

One profile = one container = one fingerprint identity. Login
state lives in a volume and survives restarts, upgrades, and
snapshot rollback.

![Veltab console](docs/assets/console.jpg)

## Quick start

Prebuilt images (Docker required; profile containers are
`linux/amd64`):

```bash
docker run -d --name veltab --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v veltab-data:/data \
  -e ADMIN_PASSWORD=<choose-a-password-12+chars> \
  ghcr.io/veltab/veltab:latest
# UI on http://127.0.0.1:8080 — sign in as admin
```

The browser image (`ghcr.io/veltab/veltab-browser:adryfish-latest`) is pulled
automatically on first use. `API_KEY` defaults to the admin password;
set it explicitly to separate MCP/API access from console login.

Or build from source:

```bash
git clone https://github.com/veltab/veltab.git
cd veltab/deploy && ./install.sh
# generates deploy/.env with random credentials, builds, starts
```

Front the agent with Cloudflare Tunnel, Tailscale Serve, or an SSH
tunnel. **Never expose port 8080 directly**: the agent holds Docker
socket access, which is host-root equivalent.

## Veltab Cloud node (zero-config)

Join a machine to [Veltab Cloud](https://veltab.app) with one
command — the only setting is the registration token from the
console:

```bash
docker run -d --name veltab --restart unless-stopped \
  -e CLOUD_REGISTRATION_TOKEN=vtr_... \
  -v veltab-data:/data \
  -v /var/run/docker.sock:/var/run/docker.sock \
  ghcr.io/veltab/veltab:latest
```

No ports to publish and no tunnel to set up: Cloud assigns the
node an `n-<node-id>.veltab.app` hostname, and the agent runs the
bundled `cloudflared` itself (token persisted in the data volume,
0600, never logged). The browser image is pulled automatically
on first use. Recreating the container without the token reuses
the registration from the volume. Optional overrides:
`CLOUD_NODE_NAME`, `CLOUD_REGION`, `CLOUD_CAPACITY_PROFILES`;
setting `CLOUD_TUNNEL_HOSTNAME` instead switches to a manually
operated tunnel (legacy mode).

## Highlights

- Management UI, REST API, MCP server (snapshot/click/type/wait/
  tabs/downloads/upload + profile management)
- Watch/control lease: watching never disturbs automation;
  taking control pauses the AI explicitly
- Authenticated proxies (SOCKS5/HTTP) with exit-IP timezone/language
  auto-calibration through the proxy
- Snapshot/rollback, encrypted backup/restore, scheduled backups
- Multi-user roles, audit log, health watchdog, idle auto-stop
- Extensions, fingerprint self-check, disk/cache management

## Architecture

Go single-binary agent + fingerprint-chromium profile image.
See DESIGN.md and docs/adr/.

## License

AGPL-3.0 with commercial dual licensing. See LICENSE and NOTICE.
The hosted cloud edition is a separate proprietary product.

## MCP

The agent exposes an MCP server (Streamable HTTP) at `POST /mcp`,
authenticated with the API key from `deploy/.env` as a Bearer
token. Standard MCP client configuration:

```json
{
  "mcpServers": {
    "veltab": {
      "url": "https://your-host.example.com/mcp",
      "headers": { "Authorization": "Bearer <API_KEY>" }
    }
  }
}
```

Tools cover profile management plus page operation
(snapshot/click/type/scroll/wait/tabs/downloads/upload).
Page operations refuse while a human holds the control lease.

## Known limitations

- WebGL reports SwiftShader (no GPU in the profile container);
  the fingerprint self-check flags this honestly.
- Fonts cover Latin/CJK/emoji basics, not a full Windows set.
- One host per agent; multi-host federation is a cloud-edition
  feature.
- Registry stores proxy/VNC secrets in the data volume; protect
  backups, prefer encrypted backup downloads.
