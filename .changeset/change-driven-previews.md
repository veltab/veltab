---
"@veltab/contract": patch
"@veltab/host": patch
"@veltab/gateway": patch
"@veltab/console": patch
---

Change-driven card previews replace the 60s blind screenshot
poll. The browser image's sidecar now probes the guest display
every ~2s (five scrot region tiles reduced to quantized block
luminance) and advances a frame version only when the desktop
actually changed; it serves the version over
`GET /screenshot/version`, a 960px-wide thumbnail via
`GET /screenshot?thumb=1`, and a lifecycle bump via
`POST /screenshot/invalidate` (all three in the contract's
SIDECAR_ROUTES). @veltab/host exposes the three calls
(`sidecarScreenshotVersion`, `sidecarInvalidateScreenshot`, and
a `thumb` option on `sidecarDesktopScreenshot`). The gateway
adds `GET /v1/profiles/:id/screenshot/version`, treats the
frame version as the screenshot ETag (304 on If-None-Match),
and serves `?variant=thumb` from a new optional
`screenshotThumb` dep beside the new optional
`screenshotVersion` dep. The console's ProfileThumb polls the
version (~4s while visible, plus on viewport entry and document
visibility return) and downloads a frame only on a change, so
an idle profile transfers no images at all and an active one
refreshes within seconds. The local server wires the new deps
and invalidates the guest's frame version when a profile
finishes starting.
