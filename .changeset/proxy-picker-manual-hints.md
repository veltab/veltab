---
"@veltab/console": patch
---

Fix two ProxyPicker manual-mode hints: the "Also save to the proxy library" switch no longer renders when the proxy library is unavailable in the edition (it promised a mode the picker cannot offer), and the "exit is detected automatically when the browser is created" note now shows whenever the edition has no pre-check, even before a proxy link is pasted.
