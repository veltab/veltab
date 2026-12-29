---
"@veltab/kasm-client": patch
---

Fix the permanent black content area on connections established under Scale = Original (resize=off): `Display.viewportChangeSize` now maintains the primary screen extent (`x2`/`y2`) when it assigns `serverWidth`/`serverHeight`, like every other writer. Without it the extent stayed 0 for such connections and `_processRectScreens` clipped every rect not touching the top/left edge to zero screen locations — frames completed but painted nothing (ADR-0055).
