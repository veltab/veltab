---
"@veltab/gateway": patch
---

Migrate the MCP page tools onto PageDriver (ADR-0043). The
gateway's withCdp plumbing and its inline page scripts are
gone: a per-engine factory seam binds CdpPageDriver for
chromium profiles and BridgePageDriver for firefox profiles,
and every page tool (navigate, evaluate, screenshot, snapshot,
click, type, scroll, wait_for, tabs, page_text) calls the
driver. The five synthetic input helpers (clickAtScript,
clickSelectorScript, typeAtScript, typeSelectorScript,
scrollScript) and their call sites are deleted — input flows
exclusively through the drivers' trusted paths. Firefox
profiles are no longer refused for page operations; the
previous "no CDP endpoint" gate is removed, and tool names,
parameters, and result shapes are identical on both engines.
This completes the code side of D1 (Firefox MCP page tools);
D1 closes when the tools are verified against a real Firefox
profile after release.
