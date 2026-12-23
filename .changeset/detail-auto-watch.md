---
"@veltab/console": patch
---

Opening a running browser's detail page now enters the live view
directly: the watch stream starts on page open instead of waiting
for a Watch click. A human lease held by the account still
restores control mode, an explicit ?live= mode still wins, and a
manual Disconnect stays final — nothing auto re-enters within the
page after a deliberate exit.
