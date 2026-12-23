# 0039 — Playwright (Juggler) endpoint in the self-hosted edition

Status: accepted (2026-12-23).

## Context

The shared MCP tool table has always carried
`veltab_playwright_url`, but the self-hosted server never injected
the gateway's `playwrightUrl` dependency, so the tool answered
"the Playwright endpoint is cloud-only" and external Playwright
clients could not drive a local Firefox profile — only the
built-in, bridge-driven MCP page tools worked. The open-source
edition is the complete product; the cloud adds commercial
services on top. An automation endpoint is core product.

The in-image Firefox bridge already runs a Playwright
`launchServerShared` WebSocket on the container's loopback
port 9334 — the guest contract's `bridgeWs` service — for its
own page operations. The local runtime reaches every guest
service through `Runtime.connect`, and the CDP relay already
pipes raw Node upgrades through such a channel.

## Decision

- **MCP surface.** The local server injects `playwrightUrl`
  into the shared gateway's MCP routes, returning
  `ws://<server>/playwright/<profileId>`. The gateway tool now
  checks the engine itself (a non-Firefox profile gets the
  "use veltab_cdp_url" answer) and returns the same usage note
  as the cloud tool, including the one-client rule and the
  patched-Playwright (< 1.63) requirement. Contract tool
  descriptions no longer frame the endpoint as cloud-only.
- **Relay.** `GET /playwright/:id` is served by the local
  server's Node upgrade router as a raw pipe to the profile's
  `bridgeWs` channel at container path `/` — the same pipe the
  CDP relay uses, no new transport. A plain (non-upgrade) HTTP
  request gets the cloud route's `INVALID_ARGUMENT` response
  instead of the console SPA.
- **Pre-checks, before any byte is piped** (the cloud gateway's
  rules, in the local edition's terms): an authenticated
  session/API-key identity is required — signed takeover tokens
  are not accepted here; viewer identities are refused; the
  profile must exist, run the Firefox engine, and be running;
  a held human lease refuses the connect (`LEASE_HELD`); and
  one external Playwright client per profile at a time
  (`PLAYWRIGHT_CONNECTION_LIMIT`), tracked in-process.
  Refusals are plain HTTP error responses with the cloud's
  `{error, reason}` shape.
- **Audit.** Connects and disconnects are recorded in the
  local audit log (`playwright_connect` /
  `playwright_disconnect`, with profile id and user agent).
  The audit is connection-level: the raw pipe cannot inspect
  Playwright frames, so per-method counters are not recorded
  locally.
- **Lifecycle.** The connection slot frees when the socket
  closes. Stopping the profile kills the container, which
  tears the channel and the pipe down with it — no relay state
  survives a stop, and a stopped profile refuses new connects
  (`PROFILE_NOT_RUNNING`). Nothing is persisted.
- **Node mode.** The relay exists only in the local server's
  upgrade router; the NodeLink agent mode does not serve it,
  matching the cloud's refusal for node-hosted profiles.

## Chromium

Chromium profiles have no Juggler endpoint by protocol.
Playwright drives them over CDP — `veltab_cdp_url` and the
`/cdp/:id` relay, both already served locally — so there is
nothing to add for that engine; the Playwright endpoint is
Firefox-only in both editions.
