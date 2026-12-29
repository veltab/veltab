---
"@veltab/contract": patch
"@veltab/gateway": patch
"@veltab/console": patch
---

Record watch-stream disconnect episodes in the profile's operation stream (ADR-0057). The contract gains the closed stream-event wire shape (`streamDisconnect` / `streamRecovered`, sanitized detail allowlist) and the gateway a `POST /v1/profiles/{id}/stream-events` append route for profile-scoped callers. The console player reports an episode when an established stream drops — with the framed client's close reason/code when its build provides them, seconds since connect, and the client reconnect attempt — and a recovery entry naming which side recovered it (the client's own auto-reconnect or the shell's re-issue loop) with the down duration. While the client is inside its own reconnect attempts the player now shows only a small non-covering hint; the opaque "Reconnecting" mask is reserved for shell-owned recovery.
