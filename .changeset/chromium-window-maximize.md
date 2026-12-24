---
"@veltab/browser": patch
---

Chromium profiles now actually open with the browser window
filling the desktop. The engine sizes its initial window to
the persona's available screen at creation time, overriding
the launch flags and the entrypoint's normalized
window_placement, so BrowserService enforces the maximized
window over CDP (Browser.setWindowBounds) once the browser is
ready on every start. Best-effort: a failure never fails a
start.
