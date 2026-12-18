# 0026 — Camoucat bridge: in-process Playwright server for the Juggler channel

Status: accepted (2026-12-18).

## Context

Spec 0002 (veltab-cloud `docs/specs/0002-juggler-external-access-security.md`)
opens the Playwright/Juggler channel externally through the cloud gateway;
camoucore's own `launchServer()` refuses persistent contexts, so the bridge
must launch via playwright-core's server API and serve the pre-launched
browser (spike-verified 2026-12-18).

## Decision

- The bridge launches the persistent context with
  `server.createPlaywright().firefox.launchPersistentContext`, and serves it
  via `remote.PlaywrightServer` `launchServerShared` (`maxConnections` 3) on
  `127.0.0.1:BRIDGE_WS_PORT` (default 9334, loopback only, never published).
- The bridge's `/op` surface connects back as a loopback client and uses
  `contexts()[0]`, so `/op` semantics are unchanged and both surfaces share
  one context.
- One server instance per launch; `/close` disconnects the loopback client
  then closes the server.
- Containment filtering of destructive protocol calls lives in the cloud
  gateway relay (DO), not the stock PlaywrightServer (per finalized design
  recorded against cloud ADR-0053).

References: cloud Spec 0002 (`docs/specs/0002-juggler-external-access-security.md`)
and cloud ADR-0053.
