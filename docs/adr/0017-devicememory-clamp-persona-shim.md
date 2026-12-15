# ADR-0017: Clamp navigator.deviceMemory in the persona shim

## Status

Accepted (2026-12-15).

## Context

The fingerprint engine derives `navigator.deviceMemory` from the
profile seed. Probing seeded browsers surfaced values above 8
(observed: 16). Stock Chrome never reports more than 8: the
Device Memory API quantizes the value and caps it at 8 GiB, so a
reading of 16 is a one-glance bot tell on any page that checks it
— the same class of problem ADR-0016 fixed for the empty plugin
list.

The value is engine-derived, not stored profile data, so there is
nothing to migrate: whatever layer corrects it must run at
browser start for every profile, existing ones included.

## Decision

Extend the persona shim (ADR-0016) with a `deviceMemory` clamp:
at document start (MAIN world), wrap the native
`Navigator.prototype.deviceMemory` getter and return
`min(native, 8)`. Values already in range pass through untouched,
and the patch is skipped entirely where the native attribute is
absent (non-secure contexts). Because the shim ships in the
browser image and the entrypoint always loads it, every profile —
including ones created before this change — picks the clamp up on
its next start, on both the node and the cloud-container backends
(the cloud image copies `/opt/persona-shim` from this image).

## Consequences

- Seeded personas can no longer report a deviceMemory that stock
  Chrome cannot produce.
- The clamp is a page-world patch, like the plugin replica: it
  shares that mechanism's detectability trade-offs, accepted in
  ADR-0016. An engine-level cap would be preferable if the
  fingerprint engine grows a knob for it; the shim clamp can then
  be retired.
