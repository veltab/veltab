# Veltab

[![CI](https://github.com/veltab/veltab/actions/workflows/ci.yml/badge.svg)](https://github.com/veltab/veltab/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/veltab/veltab?filter=v*)](https://github.com/veltab/veltab/releases)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

**Every tab, a world apart. 一页一世界，彼此零关联。**

Veltab is a fingerprint-browser profile manager: each profile is an
isolated browser identity (engine, seed-derived fingerprint, proxy,
login state) running in its own container, with a console, a REST
API, an MCP server, human watch/takeover streaming, and automation
channels. This repository is the open-source, self-hosted edition;
Veltab Cloud is the hosted superset.

> **Just want to try it?** [Veltab Cloud](https://veltab.app) runs the
> same product hosted — free sandbox, zero setup, MCP endpoint ready.
> Sign up and drive your first browser in under a minute.

## Quick start

```bash
git clone https://github.com/veltab/veltab
cd veltab/deploy
./install.sh
```

The installer generates `.env` (admin password + API key), pulls
the images, and starts everything on
[http://127.0.0.1:8080](http://127.0.0.1:8080) — user `admin`.
Requires Docker with Compose v2. Profile containers publish no
ports; the server is the only component with a Docker socket.

## Engines

Two engines, public names only: **Chromium** (CDP automation,
camera passthrough) and **Firefox** (passes strict sign-in gates,
Playwright-over-bridge on Cloud). The engine is pinned at profile
creation. See `docs/adr/0031`.

## Development

```bash
bun install
bun run dev        # server on :8080 + console on :5173
bun run check      # full gate: typecheck, tests, contract, ui rules
bun run check:fast # typecheck + rules only
```

Requires Bun (tooling) and Docker (the server runtime is Node 24;
`bun` also runs it locally).

## Architecture

```
apps/web            console host (SPA) — auth, routing, edition glue
apps/veltab         server — DockerHost adapter + local auth/store/audit/geo
packages/contract   wire contract: /v1 shapes, engines, guest contract, MCP tools
packages/host       host ports (Runtime/Channel/ProfileData) + FakeHost + contract tests
packages/browser    domain: profile model, engine + proxy registries, BrowserService
packages/gateway    /v1 routes + MCP + stream-proxy rules
packages/console    shared console UI (both editions)
packages/ui         shadcn components + Veltab Cloud Console tokens
image/browser       the browser image line (chromium/firefox + data sidecar)
```

`docs/adr/` records the decisions (start at `0029` for the current
architecture). AGPL-3.0 with commercial dual licensing — see
`LICENSE` and `SECURITY.md`.
