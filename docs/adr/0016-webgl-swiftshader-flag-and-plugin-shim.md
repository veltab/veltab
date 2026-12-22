# ADR-0016: WebGL needs --enable-unsafe-swiftshader; empty plugin list gets a persona shim

Status: accepted (2026-12-16).

## Context

The production fingerprint selfcheck (2026-12-15, profile on the
ruidemac-mini node) failed three items: `webgl`, `plugins` (0),
and `tz-vs-exit` (a genuine timezone/exit mismatch — the check is
correct there and is not changed by this ADR). Investigation with
the pinned fingerprint-chromium build (150.0.7871.186) found:

- **WebGL was entirely unavailable, not merely unmasked.** The
  containers have no GPU, so WebGL must fall back to SwiftShader.
  Since Chrome 128 that software fallback is gated behind
  `--enable-unsafe-swiftshader`; without the flag
  `getContext('webgl')` returns null and the selfcheck's renderer
  probe reads nothing. The entrypoint passed `--disable-gpu` and
  never the opt-in flag. With the flag, the same binary reports
  the fingerprint engine's seed-derived GPU persona, e.g.
  UNMASKED_VENDOR `Google Inc. (NVIDIA)`, UNMASKED_RENDERER
  `ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11
  vs_5_0 ps_5_0, D3D11)`, 35 WebGL1 extensions, WebGL2 working —
  a plausible Windows GPU. No build change is needed: the persona
  was already there, just unreachable.
- **The empty plugin list is a Rosetta-environment defect.**
  The same published image (v0.5.6), same seed and flags, reports
  the standard five PDF plugins (`PDF Viewer`, `Chrome PDF
  Viewer`, `Chromium PDF Viewer`, `Microsoft Edge PDF Viewer`,
  `WebKit built-in PDF`) and `pdfViewerEnabled: true` on native
  x86-64 — across seeds and fresh/persistent profiles — but
  `plugins: []`, `mimeTypes: []`, `pdfViewerEnabled: false` when
  run under Rosetta 2 on the Apple Silicon node. The internal PDF
  viewer simply never registers there, and the fingerprint engine
  does not spoof plugins, so every page in a node browser on
  Apple Silicon exposes the empty list: a one-glance bot tell
  that no profile setting can avoid.
- The selfcheck's `screen` item was a hardcoded pass in both
  implementations despite the expected resolution being known
  (seed-derived on nodes, configured on cloud profiles).

## Decision

1. **Entrypoint passes `--enable-unsafe-swiftshader`** alongside
   `--disable-gpu`, restoring WebGL (and the GPU persona) in the
   GPU-less container on both backends.
2. **A built-in "persona shim" extension ships in the browser
   image** (`image/browser/persona-shim`, always loaded by the
   entrypoint). Its MAIN-world document-start script does nothing
   unless `navigator.plugins.length === 0`; in that case it
   installs a faithful replica of the standard plugin set —
   real PluginArray/MimeTypeArray/Plugin/MimeType prototypes,
   index and named properties, working item()/namedItem()/
   refresh(), mime-type back-references, and
   `pdfViewerEnabled: true` — replicating field-for-field what
   the same build reports natively. Verified against the shipped
   binary: inert on a healthy profile, and structurally
   indistinguishable by the common checks when active.
3. **The selfcheck `screen` item now compares** the probed
   resolution against the expected one (seed-derived table on
   the agent; the configured screenWidth/screenHeight for cloud
   container profiles), and the agent's `webgl` failure carries
   the same explanatory detail string as the cloud's instead of
   an empty detail. Check criteria are otherwise unchanged and
   are documented on `buildSelfChecks`.

## Consequences

- WebGL-dependent detection surfaces (renderer string, extension
  set, WebGL2) now present the seed persona instead of "no
  WebGL" on every backend.
- Node browsers on Apple Silicon no longer advertise an empty
  plugin list. The shim is a replica, not the real PDF viewer:
  PDF files still cannot render inline in that environment, and
  deep prototype forensics beyond the common structural checks
  are out of scope — an empty list fails those checks with
  certainty, the replica passes the common ones.
- The shim extension is visible in the browser's extension list
  (loaded from `/opt/persona-shim`); it has no UI, no network
  access, and no effect when the native plugin list is healthy.
