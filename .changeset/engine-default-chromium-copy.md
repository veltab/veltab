---
"@veltab/console": patch
"@veltab/contract": patch
---

Chromium is the default engine again: Google sign-in works on both
engines, so the engine picker leads with Chromium and drops the
outdated sign-in warning. Engine capability facts in
`@veltab/contract` and the picker copy are rewritten concise and
per-engine, card and detail version labels now name the profile's
actual engine (Firefox profiles no longer get a `Chrome` prefix),
and all copy is updated across the 8 console locales.
