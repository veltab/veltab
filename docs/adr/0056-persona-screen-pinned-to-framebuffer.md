# ADR-0056: The persona screen is pinned to the framebuffer

- Status: Accepted
- Date: 2026-12-30
- Related: ADR-0047 (image diet and start ordering), ADR-0048
  (Windows-only fingerprint platform).

## Context

Two different components chose a Chromium profile's screen, and
they never agreed:

- The **framebuffer** — the KasmVNC desktop geometry and the
  browser window size — comes from the profile's effective
  screen: the explicit screen override when one is set, else the
  seed-derived screen, delivered to the image as `SCREEN`.
- The **`screen.*` values a page reads** come from the engine's
  persona draw (`DerivePersona(seed)`), an independent weighted
  draw over a 9-entry pool (1920x1080 at 0.40 combined weight,
  1366x768, 1536x864, 2560x1440, 3840x2160, 1440x900, 1600x900,
  1680x1050, plus an avail-height variant).

Measured in production (2026-12-29): a profile whose framebuffer
ran at 1920x1080 reported `screen` 1600x900 to pages, so the
page's own viewport (`window.innerWidth`, up to the full 1920)
was **larger than its screen** — a geometry no real machine
produces, and a one-line detection for any site that checks.

The domain model made this worse: `screenForSeed` predicted the
draw with a 5-entry `seed % 5` table that matches neither the
framebuffer resolution nor the engine's actual draw, so no
selfcheck could assert the screen from first principles.

## Decision

**Pin the reported screen to the framebuffer with the engine's
own override flags.** The image entrypoint's Chromium launch
appends, derived from the same `SCREEN_W`/`SCREEN_H` variables
the framebuffer geometry is built from:

- `--fingerprint-screen-width` / `--fingerprint-screen-height` =
  the effective screen,
- `--fingerprint-avail-width` = the same width,
- `--fingerprint-avail-height` = height − 40 (the taskbar the
  persona pool models).

The flags take priority over the persona draw, so
`screen == framebuffer` holds by construction for every profile,
whatever its seed draws. Firefox is untouched (its screen comes
from its own persona config, not this draw).

**`screenForSeed` now replicates the draw it used to guess.** It
reproduces the engine's schema-1 derivation exactly — SplitMix64
master seed, MT19937-64 (BigInt), the five weighted draws in
source order (version, tier, cores, memory, screen) over the
9-entry pool — and returns `{width, height, availWidth,
availHeight}`. It stays the single source for "what the engine
would draw unpinned" (the guest-screen fallback and the
selfcheck's reference model), gated by a 10,000-seed oracle test
against the engine reference implementation
(`packages/browser/test/fixtures/persona-screen-oracle.txt`):
agreement must be 100%.

**The selfcheck asserts coherence, not a table entry.** The
screen item (shared check logic in
`packages/browser/src/fingerprint-checks.ts`, applied by the
editions' selfcheck channels) requires:

- `screen.width/height` == the pinned launch value,
- `availHeight` ∈ {height, height − 40},
- `innerWidth` ≤ `screen.width` and `innerHeight` ≤
  `screen.height` — permanent hard assertions; the
  impossible-geometry tell above must never pass silently again.

## Consequences

- The persona pool's screen diversity no longer reaches pages:
  a profile reports the screen it was configured with. That is
  the honest value — it is the display the machine actually
  runs — and per-profile variety still comes from the profile's
  own screen setting.
- The seed's remaining persona draws (version, tier, cores,
  memory, GPU) are unaffected; only the screen draw is
  overridden, by the engine's designed priority (flag > persona).
- `screenForSeed`'s return type changed from a `"WxHxD"` string
  to the `PersonaScreen` object; the old `SCREENS` table is
  deleted. Consumers format the string form themselves
  (`screenSizeForSeed` keeps the `"WxH"` convenience).
