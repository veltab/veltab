---
"@veltab/console": patch
---

Live sessions no longer settle into a disconnected state
(ADR-0042). Return to AI and control-lease expiry now land
back in watch mode on the same live view instead of tearing
the session down; dropped or never-connecting streams retry
with backoff indefinitely while the page is open — escalating
to a fresh host-issued session periodically — and re-enter in
the same mode unless a deliberate control exit latched it to
watch (ADR-0014). Only an explicit Disconnect, a stopped
profile, or leaving the page ends the live view.
