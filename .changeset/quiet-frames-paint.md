---
"@veltab/console": patch
---

Fix the Watch ↔ Take over switch still landing on a black picture under the Original (1:1) scale after the promotion refresh shipped in ADR-0051: the framed client's frame queue could discard a superseded frame unpainted, permanently losing regions the server believes were delivered, and the promotion refresh was requested while the initial burst was still draining through that queue. The client now force-paints queued frames instead of discarding them and flushes its queue before answering a `refresh`; the shell additionally verifies the promoted frame after the switch and re-posts `refresh` to the live frame while its canvas still samples blank, so a full frame is re-requested into a drained queue (ADR-0052).
