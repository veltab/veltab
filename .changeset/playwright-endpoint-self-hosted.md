---
"@veltab/gateway": patch
"@veltab/contract": patch
---

Playwright (Juggler) endpoint for the self-hosted edition: the gateway's `veltab_playwright_url` MCP tool is real outside the cloud — it checks the engine, returns the edition-served `ws://…/playwright/<id>` URL with the one-client usage note, and the contract tool descriptions and feature matrix (`playwright-juggler-endpoint`: done) stop framing the endpoint as cloud-only. The local server serves the relay itself (ADR-0039).
