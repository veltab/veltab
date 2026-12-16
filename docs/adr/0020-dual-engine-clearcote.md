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
4. Self-check criteria follow the measured semantics: canvas pass
   requires the content-canvas (gradient+text) hash to be equal across
   two loads AND solid+gradient readback under 1 s (no hang), judged
   per profile on its own site — cross-site uniqueness is NOT a
   criterion (measured: Clearcote open edition farbling is seed-derived
   only, identical across sites). Audio is metadata only: pass when
   `AudioContext.sampleRate` is a standard step (44100 or 48000; a
   seeded persona reports 48000); the render hash is host-identical on
   every engine and is never a uniqueness criterion.

### Node capability

Agents report `supportedEngines: ["adryfish", "clearcote"]` on
register and heartbeat. Absence of the field (old agents) means
adryfish-only for Cloud scheduling.

### Rosetta (Mac node) verification

Measured 2026-12-16 on ruidemac-mini (Apple Silicon, Colima vz +
Rosetta, `--platform linux/amd64`), with the Clearcote variant image
built on the node and run as a standalone container (node agent and
its profiles untouched; test container and image deleted after):

- Persona semantics verified (headless run with the exact entrypoint
  flag set, seed 11111, windows persona): `navigator.plugins` is the
  standard **5** PDF plugins and `pdfViewerEnabled` is true natively —
  unlike adryfish under Rosetta, Clearcote does **not** lose its
  plugin list, so the shim's plugins replica is a no-op safety net
  for this engine (its deviceMemory clamp still applies).
  UA-CH brands carry `Google Chrome 151` with full version
  `151.0.7922.108`; the WebGL vendor/renderer report exactly the
  pinned GPU pair (`Google Inc. (NVIDIA)` / ANGLE RTX 3060 D3D11);
  solid-canvas pixel reads back exact and the solid+gradient+text
  readback takes 23.9 ms under emulation (no hang);
  `AudioContext.sampleRate` is 48000.
- **Headful startup is NOT cleared on Rosetta**: in the full
  container (KasmVNC + entrypoint), the Clearcote browser process
  stayed blocked during startup — the CDP port never bound within
  10 minutes at ~1 s of CPU — while headless Chromium 151 on the
  same node and image runs fine, and adryfish headful containers
  run on this node in production. Clearcote profiles must not be
  scheduled onto Rosetta Mac nodes until this is diagnosed
  (zygote/GPU-process interaction is the suspect area); x86 hosts
  are unaffected (the spike verified headful on native x86).

## Consequences and risks

- Host-anchored audio render hash links profiles on the same host at
  sites that use it as a strong signal. Accepted: there is no flag for
  it in the open edition.
- Clearcote is a pre-release pin (`v0.1.0-pre.26`). The brand flag and
  GPU pinning must be regression-checked on every engine bump.
- The adryfish image remains the rollback path.

## Amendment (2026-12-16): node-level supportedEngines override

Mechanism: the node agent honors `CLOUD_SUPPORTED_ENGINES` (comma-separated,
known engines `adryfish` and `clearcote`) as an operator override for the
engine list advertised to Cloud at registration and in heartbeats. Unset or
empty advertises both engines (unchanged behavior). Unknown engine names or a
list that parses empty (e.g. `,` or only spaces) fail startup validation in
cloud mode, and when a client is constructed without validation the bad value
is never advertised: resolution falls back to the conservative adryfish-only
list and logs a warning naming the invalid value and the fallback.

Why: the Rosetta headful defect above is still **UNDIAGNOSED** (suspect area:
zygote/GPU-process interaction). This override is the guard that lets a Rosetta
Mac node run a current agent without ever being scheduled Clearcote profiles.

Removal condition: the override on a Rosetta node may only be removed after the
defect is diagnosed and fixed AND a full-container headful Clearcote run passes
on that node (CDP port binds, browser usable). Until then the guard stays.

## Amendment (2026-12-16): self-check probe page

Self-check page-derived values are only meaningful on a real http(s) page where
the persona shim's content scripts run: on about:blank `navigator.plugins`
reads 0 and the self-check false-fails.

PR #35's `PickWebPage` preference was insufficient: profiles with no http(s)
target at all (created via API/MCP without a startUrl, or with all real tabs
closed) still fell back to a blank page and false-failed in production
acceptance on all three backends.

Mechanism: the agent prefers an existing http(s) target; otherwise it creates a
temporary probe target (profile startUrl when it is http(s), else
`https://example.com/`), waits for load to complete, evaluates, and closes only
the target it created.

If the probe page cannot be established or loaded, page-derived items degrade
to warn with a readable detail (`probe page unavailable: ...`) instead of
failing or erroring the whole self-check; exit-IP items are unaffected.

Cloud's DO-side self-check implementation aligns to the same semantics.

## Amendment (2026-12-16): F1b — probe page shim settlement

Production re-verification: on the Rosetta node (adryfish, ruidemac-mini),
a probe page created via `/json/new` read `navigator.plugins = 0` stably —
including on a fresh profile after a 25 s wait — giving self-check 11/12.
Navigating an existing blank page to a real https URL instead read
plugins = 5 and passed 12/12. A cloud DO-side probe on native x86 read 5,
but native x86 has a non-empty native plugin list, so that path never
exercises the persona shim's install-only-when-native-empty branch and
cannot reproduce the Rosetta defect.

Local diagnostic experiment: on Chromium 160 x86, an instrumented copy of
the shim carrying an execution marker showed the content script runs at
`document_start` on `/json/new`-created pages in both the escaped and raw
URL forms, immediately (t+0), without throwing; reload and blank-page
navigation behaved identically. Conclusion: generic `/json/new` injection
is sound. The defect is specific to the FIRST load of a DevTools-created
target under Rosetta — the new-renderer content-script registration misses
the initial `document_start`, amplified by translation slowness. Native
x86 cannot reproduce it.

Final mechanism: temporary probe targets are created at `about:blank` and
then navigated to the real probe URL via CDP `Page.navigate` — the form
verified to work in production. The agent polls a bounded settlement state
(`document.readyState`, `navigator.plugins.length`, `location.href`) on a
ticker: a complete http(s) page with plugins > 0 settles immediately; an
error page (e.g. `chrome-error://chromewebdata/`) degrades to warn without
reloading; and an unsettled first window triggers exactly one `Page.reload`
followed by a second window. A page that never finishes loading over
http(s) also degrades to warn (load timeout / navigate failure). Plugins
still 0 on a genuinely loaded http(s) page after both navigate and reload
are NOT treated as a probe problem: the shim has had the two injection
opportunities production shows it takes, so evaluation proceeds and the
main check fails the plugins item honestly rather than masking a real
persona absence as "probe page unavailable".

Open verification item: a Rosetta-node retest with the upgraded agent is
still REQUIRED and has NOT been performed in this change. The node upgrade
happens in the orchestrated re-verification stage; this change does not
claim that retest passed.
