---
"@veltab/gateway": patch
"@veltab/console": patch
---

Managed API keys for the self-hosted edition. The gateway identity now carries an optional browser scope (`profileIds`) that the profile routes and the MCP endpoint enforce, mirroring the cloud principal. The console gains an `apiKeys` capability, an `apiKeys` adapter client on the shared HTTP adapter, and a shared API keys page (key CRUD with role scope, browser scope, expiry, revocation, 24h usage stats, and quick-start snippets) with strings in all 8 locales.
