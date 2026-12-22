# 0034 — Shared packages published to npm

Status: accepted (2026-12-19). Supersedes an earlier packaging
decision (record archived privately).

## Context

The shared packages previously moved from a git submodule to
versioned GitHub-Release tarballs after npm scope ownership proved
to be a blocker. The scope has since been claimed. Tarball-URL pins
carried real costs: every shared change needed a release tag plus a
hand-run `upgrade:shared` script in the cloud repo, versions lagged
(18 console files were already behind the pin), the pin carried no
semver meaning, and four package.json files repeated the same URL.

## Decision

- All shared packages (`@veltab/contract`, `@veltab/host`,
  `@veltab/browser`, `@veltab/gateway`, `@veltab/console`,
  `@veltab/ui`) publish to the public npm registry under the
  `@veltab` scope.
- One version for the set: Changesets with a `fixed` group. A
  merged Version Packages PR bumps and publishes all of them.
- Publishing uses npm trusted publishing (the npm org authorizes
  this repository's Publish workflow via OIDC; no NPM_TOKEN
  secret, provenance attestation on).
- The cloud depends on `^<version>` ranges (Bun catalog to keep one
  copy) and pulls upgrades through Renovate; the `upgrade:shared`
  script and tarball URLs are deleted.
- This repo consumes its own packages as workspace members; no
  build step ships — packages are TypeScript source with `exports`
  maps.

## Consequences

- Consumers get normal semver resolution, lockfile integrity, and
  no install credentials.
- Publishing is gated by the same `bun run check` as every merge.
- The npm org must keep the GitHub trusted-publisher entry in sync
  with this workflow; a mismatch fails publishing loudly at release
  time, not silently at install time.
