---
"@veltab/browser": patch
"@veltab/gateway": patch
"@veltab/console": patch
---

Close the local edition's wiring gaps: the browser service now schedules
auto-snapshots in its watchdog tick and accepts proxy changes on running
profiles (applied at the next start); the gateway serves the profile
operations/metrics routes with an edition-provided operation store,
reports restartRequired on proxy-while-running updates, and maps backup
decryption failures to an explicit client error; the console's pin
capability comment no longer claims self-hosted cannot persist pins.
