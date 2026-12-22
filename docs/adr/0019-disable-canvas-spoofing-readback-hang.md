# ADR-0019: Canvas spoofing disabled — its noise path hangs/crashes canvas readback

Status: accepted (2026-12-16).

## Context

In `--fingerprint` mode, the pinned fingerprint-chromium build
(150.0.7871.186) breaks pixel readback. First observed during the
camera-passthrough spike (a solid-color canvas `getImageData`
hung the page main thread ≥ 8 s; without fingerprint mode the
same call took 0 ms) and reproduced systematically on
2026-12-16 with the pinned binary and entrypoint-equivalent
flags:

- **Hanging/crashing paths** (no return within 6 s, or the
  renderer dies with CDP `Target crashed` in < 1 s — the
  manifestation varies by host): `getImageData` on 2D and
  OffscreenCanvas contexts, `willReadFrequently` contexts,
  `drawImage`-from-WebGL followed by `getImageData`, and WebGL
  `readPixels`.
- **Trigger is content, not size alone**: solid fills and
  gradients hang from 4×4 px up (1×1 and 2×2 return); a 64×64
  canvas filled with high-entropy random pixels returns in
  0 ms, as does a text-only canvas. The engine's canvas noise
  routine apparently cannot terminate on low-entropy input —
  which is precisely what real-world probes use: fingerprint
  checkers, captchas and liveness flows overwhelmingly read
  back solid fills and gradients, so affected pages freeze or
  die before they can do anything else.
- **Unaffected paths**: `toDataURL` / `toBlob` (encode path)
  and WebGL `toDataURL` return in 1–2 ms and *are* seed-noised
  in the baseline.
- **Bisection**: the defect is specific to the engine's canvas
  module. `--disable-spoofing=font` changes nothing; removing
  `--disable-gpu` or `--enable-unsafe-swiftshader` changes
  nothing; without `--fingerprint` everything is fast.
  `--disable-spoofing=canvas` (an engine-supported switch,
  Chrome 144+) restores every hanging path to 0–2 ms, across
  seeds, verified on the full 12-test readback matrix.

## Decision

The browser image entrypoint passes `--disable-spoofing=canvas`
alongside the other fingerprint flags. Only the canvas spoofing
module is disabled; all other engine spoofing (UA/UA-Data,
platform, WebGL metadata, fonts, audio, client rects, screen,
cores, memory) stays on.

## Consequences

- Canvas readback works everywhere again: no page freeze or
  renderer crash on fingerprint probes, captchas, liveness
  checks, or any site that reads back a canvas or WebGL
  drawing buffer.
- **Accepted fingerprint-quality cost, measured**: canvas 2D
  and WebGL *render output* are no longer unique per seed.
  `toDataURL` hashes of a probe scene are identical across
  seeds 12345 / 777 / 424242 with the flag (three distinct
  hashes without it) — every profile on the same host stack
  shares one canvas hash and one WebGL-image hash. This is a
  linkability tell, but a soft one: WebGL *metadata*
  (UNMASKED_VENDOR / UNMASKED_RENDERER) was verified
  byte-identical with and without the flag per seed, and the
  rest of the persona surface (UA, platform, fonts, audio,
  client rects, screen, cores, memory, timezone, language) is
  unchanged — a full self-check surface diff shows zero
  differences outside canvas readback.
- The alternative (keep canvas spoofing) is strictly worse:
  the affected probe pattern is the *first* thing detection
  sites run, so profiles fail loudly (frozen/crashed page)
  instead of quietly sharing one signal.
- A page-level shim fallback was evaluated and rejected:
  every native pixel-returning path hangs (2D, Offscreen,
  WebGL readPixels), so a shim could only reimplement
  `getImageData` by decoding the `toDataURL` PNG in pure JS —
  heavy, slow on large canvases, visible to prototype
  forensics, and unable to cover worker/Offscreen contexts.
  The parameter fix has none of those problems.
- Revisit if upstream fixes the noise path: the engine's
  source for this build is released with the next version,
  and a minimal reproduction (solid-fill readback matrix) has
  been prepared for an upstream report. If a later pinned
  build terminates correctly on low-entropy readbacks with
  canvas spoofing on, re-enable it and re-measure uniqueness.
