---
"@veltab/console": patch
---

Watch <-> control switches in the remote player are
double-buffered (ADR-0049): the requested session loads in a
hidden frame underneath the live one and swaps in when its
first frame arrives, so the picture never drops behind the
connecting mask. A pending frame that cannot connect is
retried, then discarded, without touching the live frame; the
detail page hands control exits (Return to AI, lease expiry,
the stale-view backstop) straight to the landing watch
session instead of dropping the live session first. Toolbar
quality and scale selections survive a switch, and a new
"Switching" badge (all 8 locales) marks a buffered switch in
progress.
