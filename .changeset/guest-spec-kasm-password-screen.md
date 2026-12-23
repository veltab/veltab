---
"@veltab/browser": patch
---

Fix the browser service never passing the profile's KasmVNC password or screen override into the guest spec. `DefaultBrowserService.guestSpec()` picked only some record fields when building the engine descriptor input, dropping `kasmPassword` and `screenOverride`: containers therefore started without `VNC_PASSWORD` (the image entrypoint generated its own random one, so the gateway takeover proxy's derived credentials always failed with 401 and the watch/control player timed out) and always used the seed-derived screen. The service now passes both fields, and the engine descriptors normalize the override — stored in the wire display form (WxH) — into the guest contract's WxHx24 form.
