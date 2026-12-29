---
"@veltab/console": patch
---

Fix the Watch ↔ Take over switch landing on a black picture under the Original (1:1) scale: at promotion the shell now posts a `refresh` message to the incoming frame, which the framed client answers with its own full framebuffer refresh request, so the promoted stream repaints completely instead of waiting for an update a static remote screen never sends.
