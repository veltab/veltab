# ADR-0011: Fork the KasmVNC web client instead of shipping stock

Status: accepted (player rebrand batch, 2026-12-15).

## Context

ADR-0007 put the KasmVNC web client in front of users as-is. The
result read as someone else's product: Kasm branding everywhere,
a light splash screen against the dark Veiled Tab console, an
English-only settings surface full of streaming/statistics knobs
our tiers make meaningless, and no way to follow the console's
locale. The player also carried the client's full weight
(index.html 68.8KB, mostly inline brand SVG).

The alternatives were a from-scratch noVNC client (the protocol
deviates from RFB; the fork *is* the reference implementation —
high cost, high risk) or patching the built bundle inside the
.deb (unmaintainable). Forking the client source —
kasmtech/noVNC, the same tree Kasm builds the shipped client
from — keeps the protocol layer upstream-owned while we own the
surface.

## Decision

1. **Vendor the fork** at `kasm-client/`, pinned by commit
   (`fa18a555`, master — the shipped 1.4.0 client is
   master-shaped; the `v1.3.0` tag is the previous webpack
   generation and does not match). `kasm-client/UPSTREAM.md`
   records the pin, the license inventory, and the replay
   procedure. Veltab changes are small themed commits on top
   (debrand → theme → panel trim → locale → defaults) so an
   upstream bump is a re-import plus a replay plus the
   compatibility checklist.
2. **License posture**: client core is MPL-2.0 (file-level),
   HTML/CSS BSD-2-Clause. Modified files keep their license and
   notices; this public repo is the source offer, and the player
   links to it from its settings. The console/API only embed the
   page and are not covered. The KasmVNC server stays the
   official GPLv2 .deb, unmodified.
3. **Surface**: Veiled Tab theme as one override stylesheet
   (`app/styles/veltab.css`); standalone settings keep display +
   clipboard + connection (streaming/statistics/plumbing hidden
   in place, DOM and ui.js untouched, so URL/default-driven
   settings behave exactly as before); the shell's postMessage
   seam is unchanged and guarded by `kasm-client/verify.mjs`.
4. **Locale**: the client honors `?lang=` ahead of the browser
   language list; the console passes its locale on the embed URL.
   Dictionaries for the 8 console locales cover every string the
   trimmed UI can still show.
5. **Delivery**: the browser image builds the client in a pinned
   Node stage and replaces the .deb's `www` with the build. One
   image serves both editions, as before.

## Addendum (2026-12-15, production acceptance)

Driving the forked client against the production 1.4.0 server
found a protocol incompatibility the static checks could not: the
pinned master client sends message 184 (`videoEncodersRequest`,
a post-1.4.0 addition) after ClientInit, and the 1.4.0 server drops
the connection ~2 s in. A/B against the stock 1.4.0 client (stable)
plus frame-level traces isolated the message; the fork now skips
that one send (see `kasm-client/UPSTREAM.md`, "Server
compatibility"). Lesson recorded: client/server protocol pairing
is part of acceptance — a connected status and first frames are not
enough; the session must survive and take input.

## Consequences

- Player page weight drops where it matters (index.html
  68.8KB → 22.6KB, splash gone); the main bundle grows
  (495KB → 614KB, gzip 151KB → 186KB) because the pinned master
  adds upstream's WebRTC/RTP code, inert under our server config.
  Accepted: the pin tracks upstream's current client, and the
  frame path — not bundle parse — dominates connect time.
- Every future KasmVNC server bump now pairs with a client
  replay + compatibility checklist run (UPSTREAM.md), and
  `npm run verify` in the image build fails the release if
  branding, seam, or locale coverage regress.
