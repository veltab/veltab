# 0023 — Auto timezone/language display shows the profile's value, never the viewer's

Status: accepted (2026-12-17).

## Context

A node-backed profile whose exit geolocates to Edmonton was
calibrated correctly end to end: the node agent registry, the
stored profile row, and the API resource all carried `America/Edmonton` /
`en-CA` (audit `profile_locale_autocalibrate` present, manual
calibrations returning `changed:false`). Yet the detail page —
including on a fresh full-page read of the stopped profile — showed
「自动 · Asia/Hong_Kong」 and 「自动 · en」, and the calibrate
verdict line ("current timezone and language already match the exit
IP") appeared to contradict the values on screen.

Root cause, isolated layer by layer: the only divergent layer was
the console's rendering of the "auto" option in
`getTimezoneOptions` / `getLanguageOptions`
(`packages/console/src/locale-options.ts`). The auto option's meta
was derived from the **console viewer's own environment** —
`Intl.DateTimeFormat().resolvedOptions().timeZone` and
`navigator.language` — so the closed select presented the viewer's
timezone/language as if they were the profile's. The profile's real
effective value was rendered only in a small muted span beside the
select, which truncates away in the detail rail, leaving the
viewer's values as the only readable ones. The calibrate verdict,
computed from the stored values versus the exit, was true of the
stored values and false of the displayed ones.

An earlier fix (cloud ADR-0049) addressed a separate, real defect
in the same area — the node start-calibration write was the one
profile write that did not publish a change event, so an already
open page never received calibrated values. That fix was necessary
but not sufficient: even with events flowing, the select itself
rendered the viewer's environment.

## Decision

1. The auto option's meta is the **profile's own effective value**,
   supplied by the caller. `getTimezoneOptions(autoLabel,
   autoActual)` and `getLanguageOptions(uiLocale, autoLabel,
   autoActual)` take the profile's stored timezone/language as
   `autoActual`; the detail rows pass the profile's `timezone` /
   `language`. Viewer-environment detection
   (`Intl.DateTimeFormat().resolvedOptions()`, `navigator.language`)
   is removed from these builders entirely — no surface may present
   the viewer's locale values as a profile's.
2. When no profile value is known, the auto option carries **no
   meta** rather than a guessed one.
3. The detail rows drop the duplicate muted span next to the
   selects; the select trigger is the single on-screen source for
   the effective value, so the displayed value and the calibrate
   verdict always refer to the same stored values.

## Consequences

- Displayed value = stored (effective) value on every surface that
  uses these selects, for cloud-container and node-backed profiles
  alike (both editions share `@veltab/console`).
- The calibrate verdict ("already matches the exit IP") is once
  again consistent with what the page shows, because both are
  statements about the same stored values.
- Regression coverage in
  `packages/console/test/auto-locale-display.test.ts` pins the
  options builders, renders both selects in auto mode with a
  stopped profile's values, and asserts the viewer's timezone never
  appears.
