---
"@veltab/console": patch
---

Start URL fields no longer carry an example address as placeholder text, so an unset start URL reads as empty. The node selfcheck probe also stays on about:blank when a profile has no start URL instead of navigating to an example page.
