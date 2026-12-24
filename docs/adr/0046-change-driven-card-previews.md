# ADR-0046: Change-driven card previews

- Status: Accepted
- Date: 2026-12-24
- Related: ADR-0041 (detail page enters live view)

## Context

Since the desktop-preview fix, the console card preview is the
guest desktop frame (the sidecar's scrot capture of the X root
window), re-downloaded by every visible card on a blind 60s
timer. The timer is wrong in both directions: an idle profile
costs a full 53–76KB capture + transfer every minute forever,
while a profile whose page just navigated can show a frame up
to a minute stale (and, on capture failure, the last frame is
kept with no expiry at all). Freshness should follow change,
not the clock.

## Decision

Previews are change-driven, in three layers:

1. **The sidecar watches the display.** A probe in
   `image/browser/sidecar.mjs` samples a 4×3 grid of screen
   tiles every ~2s (scrot region captures), reduces each to a
   grid of quantized per-block luminance means, and advances a frame
   version (`<boot>.<counter>`) only when the share of blocks
   that moved beyond a noise threshold exceeds a change
   fraction — a blinking cursor or ticking clock never bumps
   it, a navigation or scroll always does. The boot segment
   makes every container start a new version lineage. The
   sidecar serves the version (`GET /screenshot/version`), a
   960px-wide thumbnail of the frame (`GET /screenshot?thumb=1`,
   cached per version), and a forced advance
   (`POST /screenshot/invalidate`).
2. **Delivery is version-gated.** The gateway exposes
   `GET /v1/profiles/:id/screenshot/version` (tiny JSON) and
   treats the version as the screenshot ETag: `If-None-Match`
   gets a 304, `?variant=thumb` serves the downscaled frame.
   Profile lifecycle transitions force a fresh frame: the
   server invalidates the guest's version when the gateway's
   `profile_started` notification fires (with retries while the
   instance finishes starting), and a container recreate changes
   the boot segment on its own.
3. **The console polls the version, not the image.**
   `ProfileThumb` asks for the version every ~4s while its card
   is visible (plus on viewport entry and when the document
   becomes visible) and downloads the thumbnail only when the
   version moved. Stopped profiles keep the previous behavior:
   no polling, the last frame stays under the stopped overlay.

The account event stream (`/v1/account/events`) was considered
for pushing invalidations and rejected: its wire contract is
profile-state sync (full profile resources), a frame event
would be a new contract message both editions' hubs must emit,
and the server would still need a per-profile version watcher
to know when to emit it — the polling would move server-side
and run around the clock, instead of existing only while a
card is actually on screen. The version poll is a ~60-byte
JSON per visible card and needs no new wire contract.

## Consequences

- Idle running profile: zero image captures/transfers per hour
  (was ~60 full frames). The only steady cost is the in-guest
  probe (twelve small region captures + a block reduction every
  2s; measured ≈72ms of work per round, ≈3% of one core).
- Active profile: a navigation shows in the card within a few
  seconds (probe ≤2s + version poll ≤4s + one thumbnail
  download), instead of up to 60s.
- Thumbnails are ~960px wide instead of full 1920px frames —
  measured 23KB vs 53KB on a real desktop (≈45% of the bytes,
  content-dependent).
- Editions wire the new gateway deps (`screenshotVersion`,
  `screenshotThumb`) on their next gateway bump; until then the
  version route 412s and thumbnails keep the legacy behavior of
  holding the last frame.
