# ADR-0047: Browser image diet and start ordering

- Status: Accepted
- Date: 2026-12-28
- Related: ADR-0028 (image release shape), ADR-0032 (one
  container = one profile), ADR-0046 (card previews)

## Context

The chromium image is 1.72GB compressed (5.3GB on disk). On
runtimes that pull it per placement (Cloudflare Containers),
the pull dominates cold start: production create→running
samples run 65–250s while the same image, already present,
boots to CDP-ready in ~20s at the 0.25 vCPU / 3GiB tier.
A layer audit found three classes of dead weight, plus two
start-ordering defects in the entrypoint:

- The Debian font packages (fonts-noto-cjk ~93MB, Liberation,
  Carlito/Caladea, Noto Color Emoji) duplicate families the
  persona font library already ships from the engine archive.
  Canvas measurement confirms every core-font probe family —
  including Noto Sans CJK SC, Liberation Sans and Noto Color
  Emoji — resolves to a persona file.
- kasmvncserver's libgl1 dependency chain installs Mesa's DRI
  drivers and llvmpipe's LLVM (~165MB). Nothing in the image
  opens a DRI device; the browsers render through their bundled
  software GL and Xkasmvnc needs only libglvnd's dispatch.
- scrot's libimlib2 hard-depends on loaders for HEIF, JPEG XL
  and PostScript, dragging in libheif's codec stack and
  ghostscript (~80MB). scrot only ever writes JPEG/PNG for the
  sidecar's preview captures (ADR-0046).
- The Node tarball's C++ headers (~67MB) are build-time only;
  no dependency shipped in the image compiles a native module.
- The entrypoint cleared /tmp/restore-done after starting the
  sidecar. A control-plane /skip posted in the window between
  the sidecar answering health and the clear was deleted again,
  so the restore hold ran out its full 180s timeout on an
  otherwise healthy start.
- The Chromium launch waited serially on the KasmVNC web
  listener (not on the CDP path) and on a foreground
  `chrome --version` probe (~1s on a small instance).

## Decision

1. The persona font library is the image's single font source.
   No distro font packages are installed. The core-font
   selfcheck floors (packages/browser) are the contract: they
   must pass from persona files alone, per platform.
2. The Mesa DRI/LLVM files, the three imlib2 loaders with
   their exclusive libraries and data (poppler cMaps,
   ghostscript resources), and the Node headers are removed
   **in the same Dockerfile layer that installs them** — a
   later `RUN rm` would only add whiteouts and the blobs would
   still ship.
3. The restore flag is cleared before the sidecar starts, so
   any /skip or /restore the sidecar accepts is honored.
4. The pre-launch wait covers only the X socket; KasmVNC web
   readiness is left to the image healthcheck and the
   gateway's watch retries. The `chrome --version` probe runs
   in the background across the KasmVNC start and is collected
   where the Chromium path consumes it.

## Consequences

- Chromium image: 1,708,668,675 → 1,539,907,871 bytes
  (`docker save | gzip -1`, −9.9%; 5.28GB → 4.7GB on disk);
  firefox shrinks by the same 169MB (all trims are in the
  shared stage). In-container create→CDP at the 0.25 vCPU /
  3GiB cap is unchanged within measurement noise (17.4–18.1s
  vs 17.5–19.6s), with the restore-hold race's +180s tail gone.
- The persona font tree (~1.19GB compressed) is now 3/4 of the
  image and is deliberately untouched: it is the measured
  anti-detection surface, not packaging waste. Splitting it
  per persona platform is a separate, larger decision.
- dpkg records for the file-removed libraries remain (they are
  hard package dependencies); later apt operations in derived
  stages see them as installed, which is the intent — nothing
  may reinstall them implicitly.
