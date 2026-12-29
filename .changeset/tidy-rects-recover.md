---
"@veltab/console": patch
---

Fix the Watch ↔ Take over switch still landing on a black picture under the Original (1:1) scale after the queue fix shipped in ADR-0052: in the framed client, an image rect whose asynchronous decode failed never entered the frame queue at all — the terminal createImageBitmap rejection only logged — so its region stayed unpainted permanently and a full-frame refresh could not heal it when the re-sent rect failed decode the same way. The client's decode is now a three-stage fallback chain (ImageDecoder, createImageBitmap, HTMLImageElement); a rect that fails every stage, or whose decode never settles, is queued as a counted `skip` rect so its frame completes whole, and a lost rect triggers a throttled full-frame refresh so the region is re-sent with fresh bytes (ADR-0053). The client half ships with the browser image; the console shell is unchanged.
