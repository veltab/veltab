---
"@veltab/contract": patch
"@veltab/host": patch
"@veltab/console": patch
---

Serve the profile preview from the guest desktop: the sidecar gains
a GET /screenshot route returning a JPEG of the X display's root
window (the frame the takeover player streams), @veltab/host
exposes it as sidecarDesktopScreenshot, and the console renders
preview images with object-contain so the full desktop frame is
shown at its real aspect instead of being cropped to the box. The
local server's screenshot capture now uses the desktop for both
engines; the previous page-viewport captures (CDP for Chromium,
the bridge screenshot op for Firefox) could never match what
opening a profile shows.
