# 0032 — One browser image line with an in-image data sidecar

Status: accepted (2026-12-19).

## Context

The browser image existed twice: `image/browser/` in this repo and
a vendored copy in the cloud repo ("keep in sync manually"), with
~275 lines of drift in entrypoint.sh alone and a cloud-only
snapshot sidecar (R2 restore/snapshot holds, extension staging).
The two data planes also differed per edition: cloud talked to the
sidecar, self-hosted used Docker archive/exec. Every engine
capability (forwarder, camera receiver, bridge, persona shim) was
assembled differently in each tree.

## Decision

- One image line lives in this repo: `image/browser/`, built into
  `ghcr.io/veltab/veltab-browser:{chromium,firefox}-<version>` per
  ADR-0031. The cloud consumes the published images; its vendored
  tree is deleted.
- Every variant ships the in-image profile-data sidecar: snapshot /
  restore (with restore-hold), extensions, downloads/upload, disk,
  clean-cache, logs, and the camera ingest port. The sidecar is
  TypeScript (Node runtime baked into the image), and its HTTP
  contract is part of `@veltab/contract` (`guest.ts`: env vars,
  ports, routes, limits) — the image and both control planes
  compile against the same constants.
- The camera receiver, CDP relay, and the firefox automation bridge
  are part of the same image and the same guest contract; they are
  not per-edition forks.
- The guest contract (env + ports + sidecar routes) is the de-facto
  runtime interface between control planes and images, now a
  typed, shared, tested one.

## Consequences

- The ProfileData port (ADR-0030) has one generic implementation;
  runtimes differ only in how they reach the sidecar port.
- Image builds stop being a drift risk: one tree, one CI, both
  editions pull.
- Chromium images gain the Node runtime (~40 MB compressed) —
  accepted for contract uniformity.
