# ADR-0009: Lease held-by-self signal and per-instance watchers

- **Status**: decided
- **Date**: 2026-12-14

## Context

The shared player showed "Controlled by another user" even when
the lease holder was the same user in another window, and the
viewer count depended on a heartbeat period that raced the
server's watcher window (Cloud used 60s for both). The full
analysis and the metering check against watch burn live in the
Cloud repo's ADR-0025; this ADR records the shared/open-source
side of the same change so both editions stay in lockstep.

## Decision

1. `BrowserLease` gains `heldBySelf?: boolean` — the only
   self/other signal; holder ids stay private. The player shows
   "You're controlling in another window" with a *Take over
   here* action when true, and "Controlled by another user"
   only when the holder is someone else. Editions that cannot
   tell leave it undefined and the console does not guess.
2. This edition stamps `leaseHeldBySelf` in the HTTP layer
   (the lease manager has no caller context; the handler does),
   comparing the active holder to the caller's username.
3. Watch heartbeats drop from 60s to 20s and carry a
   per-player-instance watcher id; this edition's lease manager
   keys watchers as `username#watcherId` when a valid id is
   supplied. The existing `WatcherTTL` (90s) already tolerates
   missed beats; Cloud aligns to the same 90s (ADR-0025 there).
