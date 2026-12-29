---
"@veltab/contract": patch
"@veltab/gateway": patch
"@veltab/console": patch
---

Add the `veltab_list_proxies` MCP tool: it lists the proxy library in the same wire shape as `GET /v1/proxies`, including each entry's detected exit (exitIp, exitCountry, exitRegion, exitCity, exitTimezone, exitLanguage) so an agent can choose a proxy by where it exits before binding it. The gateway answers `supported: false` when the deployment has no proxy library. The console proxy list now shows the detected exit under the exit-region column — place on the first line, exit IP and timezone beneath it — and search matches the exit fields.
