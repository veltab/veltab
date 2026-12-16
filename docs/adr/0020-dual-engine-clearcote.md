# 0020 — Dual fingerprint engines: per-profile engine, Clearcote variant

Status: accepted (2026-12-16).

## Context

The pinned fingerprint-chromium build (adryfish 150.0.7871.186) hangs
or crashes canvas readback on low-entropy probes; the workaround
disables the canvas spoofing module entirely (docs/adr/0019), which
removes a seed-unique signal from every profile on a host. Wanting the
canvas module back, and wanting freedom from that upstream's control,
motivated a second engine: Clearcote open edition.

Spike on Clearcote open v0.1.0-pre.26 (Chromium 151.0.7922.108),
verified at pin time by SHA-256 against the official
`.sha256`/`SHA256SUMS` and by GPG signature with the Clearcote release
key (fingerprint `CA96 F185 … B7A8 6B0F`):

- **Canvas**: readback takes 0.02–1.5 ms on the paths that hang in
  adryfish, and content hashes are seed-unique across profiles.
- **Canvas per-site farbling**: NOT observed — the hash is seed-derived
  and identical across sites (not per-site noise).
- **Audio**: render hash is host-identical; metadata follows the
  persona.
- **WebGL**: renderer string is host-anchored.

## Decision

A profile pins its engine at creation: `profile.engine` is `clearcote`
or `adryfish`; empty means `adryfish`, so existing data is untouched.
Cloud backfills/defaults are Cloud's side of the contract.

The node agent selects the browser image per engine —
`ghcr.io/veltab/veltab-browser` for adryfish,
`ghcr.io/veltab/veltab-browser-clearcote` for clearcote — and passes
`BROWSER_ENGINE=adryfish|clearcote` into the container. Both images are
built from `image/browser/Dockerfile` with `BROWSER_VARIANT` selecting
the pinned browser tarball; everything else (KasmVNC fork client, gost,
veltab-camera, persona-shim, fonts, entrypoint) is shared. The
entrypoint flag sets differ only in that clearcote drops
`--disable-spoofing=canvas` (its canvas farbling is seed-derived and
readback-safe) and pins the GPU flags when `GPU_RENDERER` is supplied;
the adryfish branch is unchanged.

### Hard integration rules

1. `--fingerprint-brand=Chrome` is always set: UA-CH otherwise lacks
   Google Chrome, whatever the platform.
2. The persona-shim `deviceMemory` clamp `min(native, 8)` stays for
   Clearcote — its `--fingerprint-device-memory` flag is deliberately
   NOT used, so there is a single track. The plugins shim stays
   install-only-when-native-empty; its logic is unchanged.
3. WebGL GPU strings are pinned by the persona layer from the profile
   seed (`internal/profile` `GPUPersonaFor` pools): Windows →
   ANGLE D3D11 real strings, Linux → ANGLE OpenGL (Mesa/driver)
   strings, macOS → ANGLE Metal. The same seed yields the same pair
   across restarts.
4. Self-check criteria follow the measured semantics: canvas is judged
   on content-canvas hash stability across loads and readback < 1 s
   (not cross-site uniqueness); audio is judged on metadata only
   (sampleRate follows the persona, 48000 seeded) because the render
   hash is host-identical.

### Node capability

Agents report their supported engines `["adryfish","clearcote"]` on
register and heartbeat. Absence of the field (old agents) means
adryfish-only for Cloud scheduling.

### Rosetta (Mac node) verification

Rosetta re-check on ruidemac-mini: PENDING — filled in by the
verification pass of this change.

## Consequences and risks

- Host-anchored audio render hash links profiles on the same host at
  sites that use it as a strong signal. Accepted: there is no flag for
  it in the open edition.
- Clearcote is a pre-release pin (`v0.1.0-pre.26`). The brand flag and
  GPU pinning must be regression-checked on every engine bump.
- The adryfish image remains the rollback path.
