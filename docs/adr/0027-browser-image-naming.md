# 0027 — Browser images: one repository, engine-prefixed tags

Status: accepted (2026-12-18).

## Context

Each browser engine published to its own GHCR repository —
`veltab-browser` (adryfish), `veltab-browser-clearcote`,
`veltab-browser-camoucat` — each carrying `v<release>` and `latest`
tags. The repository name and the tag both had to be known to name
one engine's image, the adryfish repository name did not say which
engine it held, and every new engine would have added another
repository. (The naming in ADR-0020 reflects the per-repository
scheme this supersedes.)

## Decision

- One repository for all browser engines:
  `ghcr.io/veltab/veltab-browser`.
- Tags are always engine-prefixed: `<engine>-<version>` for a
  release (e.g. `camoucat-0.5.21`) and the moving `<engine>-latest`.
  No unprefixed tags are published. Multi-arch manifests hang off
  the same tag, as before.
- The agent's per-engine defaults follow the scheme:
  `BROWSER_IMAGE` → `:adryfish-latest`,
  `BROWSER_IMAGE_CLEARCOTE` → `:clearcote-latest`,
  `BROWSER_IMAGE_CAMOUCAT` → `:camoucat-latest`. The env overrides
  themselves are unchanged.
- The agent binary image (`ghcr.io/veltab/veltab`) is not a browser
  image and keeps its existing `v<release>` / `latest` tags.
- Cutover: the first release under this scheme publishes all three
  engines' prefixed tags; once they are verified in production, the
  two old repositories (`veltab-browser-clearcote`,
  `veltab-browser-camoucat`) and every unprefixed tag in
  `veltab-browser` are deleted — no rollback retention (standing
  rule: no legacy compatibility in the development stage).

## Consequences

- Anything pinning an engine image by repository name (the cloud
  repo's container Dockerfiles, node compose files, install docs)
  moves to the prefixed tag in the same cutover.
- Running containers are unaffected; a node picks up the new
  references when its agent/compose is next upgraded.
