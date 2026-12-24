---
"@veltab/host": patch
---

Add BridgePageDriver, the Firefox implementation of the
PageDriver surface (ADR-0043), over the in-image bridge
(BridgeClient). snapshot() runs the shared PAGE_WALKER_SCRIPT
through the bridge's evaluate op, so refs are walker indices
exactly as on the CDP side — not the bridge's own snapshot op,
whose data-fp-ref scheme is a different ref space. Input
(click / type / scroll) never uses the bridge's semantic
click/type/scroll ops; the driver resolves targets itself and
composes the bridge's new generic "input" op (Playwright mouse
and keyboard primitives), mirroring the CDP driver's trusted
focus, select-all, Backspace, insertText sequence. The MCP
migration consumes this driver next; D1 closes when both land
and are verified on a real Firefox profile.
