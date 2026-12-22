# 0026 — Camoucat bridge: in-process Playwright server for the Juggler channel

Status: accepted (2026-12-18).

## Context

The Playwright/Juggler channel is also opened externally through
a gateway; camoucore's own `launchServer()` refuses persistent
contexts, so the bridge must launch via playwright-core's server
API and serve the pre-launched browser (spike-verified
2026-12-18).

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
- Containment filtering of destructive protocol calls lives in the
  gateway relay, not the stock PlaywrightServer (per the finalized
  gateway security design).
