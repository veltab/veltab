---
"@veltab/ui": patch
"@veltab/console": patch
---

Pearl shell correction: drop the floating island frame.

- The concept render's outer frame was presentation, not product:
  the shell is full-bleed again — the sidebar uses the standard
  variant, flush against the left edge at full height, and the
  content stage (`.vt-stage`) is a plain transparent surface with
  no margin, radius, border, or window shadow, so the pearl
  aurora canvas on `body` shows through the content area. The
  split window shadow tokens (`--vt-window-shadow`, `-l`, `-r`)
  and the floating-sidebar overrides in globals.css are removed;
  the active nav item's iridescent indicator now sits flush at
  the sidebar's left edge.
- Browser detail: the rail + content section loses its window
  framing (`m-3.5`, 28px radius, window shadow, ring) and renders
  flush full-height with the rail's hairline divider, keeping the
  spacing rhythm and the player card shadow.
- Everything else from the pearl redesign is unchanged: pearl
  tokens and ink/border colors, iridescent preview rims, card
  composition and lift shadows, the 30px PageHeader with the
  `listSummary` line, and the toolbar panel.
