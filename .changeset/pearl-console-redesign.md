---
"@veltab/ui": patch
"@veltab/console": patch
---

Pearl console redesign (direction "G1 floating window"):

- `@veltab/ui` tokens move to the pearl palette: pearl canvas
  (`#f6f6fb`), ink `#111324` / `#4b5068` / `#60657c`, hairline
  borders as ink alpha, error unified to `#e11d48`, the iridescent
  brand gradient (`--vt-iridescent`), deeper card/window shadows,
  and the larger radius ladder (card 18px, window 28px).
- The shell is one floating window: the sidebar uses the floating
  variant and the content stage (`.vt-stage`) is its right half —
  a 14px frame and a single deep shadow split across the seam,
  over an aurora canvas (light theme; dark keeps subtle washes).
  The iridescent gradient appears only as the active nav item's
  left indicator, the primary-action focus ring, and card rims.
- Instances page: 30px page title with a counts summary line
  (new `listSummary` catalog template in all 8 locales), the type
  tabs / search / view toggle / create action and the filter pills
  + batch bar grouped into one toolbar panel, and recomposed
  cards — preview first inside a state-tinted iridescent rim
  (full strength running, soft starting/failed, hairline stopped),
  then name + status, location, meta, and actions.
- Browser detail: rail and content merge into the same single
  window (hairline divider), roomier inspector rhythm, and the
  player card carries the card shadow.
