---
"@veltab/console": patch
---

Reorganize the player toolbar: connection and mode status
move to a left cluster (with the lease remaining-time chip
and Extend in control mode), view options (quality, scaling)
group with icons, Paste sits in a control-only action group,
fullscreen becomes icon-only, and Take over / Return to AI
share one primary slot left of a quieter Disconnect — the
bar no longer reshuffles between watch and control modes.
The detail page header actions match the bar's height and
radius. The RemotePlayer `toolbarActions` prop is split
into `toolbarStatus` and `toolbarPrimaryAction` accordingly.
