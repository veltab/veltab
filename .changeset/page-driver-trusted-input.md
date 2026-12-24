---
"@veltab/host": patch
---

Add the PageDriver abstraction (ADR-0043): one engine-neutral
page-operation surface for the MCP page tools, plus a CDP
implementation whose pointer and keyboard input is dispatched
through Input.dispatchMouseEvent / dispatchKeyEvent /
insertText — trusted events (isTrusted=true) instead of the
synthetic script-dispatched events the gateway's click/type
helpers use today. The gateway migration onto PageDriver and
the Firefox bridge implementation follow separately.
