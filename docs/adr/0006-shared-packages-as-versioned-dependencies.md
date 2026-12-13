# ADR-0006: Shared packages as versioned dependencies, not a submodule

Status: accepted, 2026-12-13. Supersedes the distribution mechanism
in ADR-0004 (the contract/feature-matrix/conformance system itself
is unchanged).

## Context

Cloud consumed `@veltab/console` and `@veltab/contract` through a
`vendor/veltab` git submodule wired into bun workspaces. That made
every Cloud clone, CI run, and Workers Builds deploy depend on
submodule state: recursive checkout flags, a pinned commit nobody
could read as a version, `workspace:*` specifiers that hid what was
actually consumed, and a whole second repository (Go binary, Docker
images, docs) checked out to use two small TypeScript packages.
Shared code should be consumed like any other dependency: named,
versioned, integrity-checked in the lockfile.

## Options considered

- **GitHub Packages (`@veltab` scope).** Publishing is easy
  (`GITHUB_TOKEN`), but GitHub Packages requires an access token to
  install even public packages. Every consumer would need a classic
  PAT with `read:packages`: local dev machines, Cloud CI, and each
  Cloudflare Workers Builds project (build secret), plus rotation.
  That replaces submodule friction with credential friction.
- **npm public registry.** The cleanest consumer experience (plain
  semver ranges, zero auth) and both packages are publish-ready
  (`publishConfig.access: public`). But the `@veltab` scope is not
  claimed yet; claiming it and configuring trusted publishing needs
  an npm account owned by the project. That is a one-time human
  setup, not something to block on.
- **Git dependency pinned to a commit/tag.** Bun/npm git
  dependencies install a repository root; they cannot select the
  `packages/console` subdirectory of this monorepo. Rejected.
- **Git submodule (status quo).** Rejected for the reasons above.
- **Versioned tarballs on GitHub Releases (chosen).** This repo's
  `Packages` workflow packs both packages with `npm pack` and
  attaches `veltab-console-<version>.tgz` /
  `veltab-contract-<version>.tgz` (+ `SHA256SUMS`) to a
  `pkg-v<version>` release. Cloud depends on the release-asset URLs;
  bun records the resolved version and integrity hash in `bun.lock`.
  Install needs no token anywhere — local, GitHub Actions, and
  Cloudflare Workers Builds all just fetch HTTPS from the public
  repo. No new account, no secret to distribute or rotate.

## Decision

- `@veltab/console` and `@veltab/contract` are real published
  packages (not `private`), versioned together: one version number
  for the pair, released as `pkg-v<version>` from this repo.
- `feature-matrix.json` moved from `docs/` into
  `packages/contract/` so it ships inside `@veltab/contract`; the
  contract, matrix, conformance cases, and check script travel with
  the pinned version.
- Cloud removes `.gitmodules`/`vendor/veltab`, drops the vendor
  workspace entries, and pins both packages to the release tarball
  URLs in `package.json` (exact version, integrity in `bun.lock`).
- Cloud CI runs the shipped check in cloud mode
  (`node_modules/@veltab/contract/scripts/check.mjs --edition cloud
  --root .`): matrix cloud evidence, MCP surface, and defaults are
  verified against the pinned contract. This repo's CI verifies the
  open-source side (generated files, OSS evidence, i18n alignment).
  Parity stays mechanical; neither side needs the other's tree.
- The open-source web app keeps consuming `packages/console` by
  path inside this repo — same-repo workspace use is not the
  problem the submodule was.

## Upgrade flow

1. Land the shared change here; bump nothing by hand.
2. Publish: push tag `pkg-v<next>` (or run the `Packages` workflow
   with a version). The workflow stamps both package versions,
   runs the contract check, packs, and creates the release.
3. In Cloud, run `bun run upgrade:shared <version>` (rewrites the
   tarball URLs), then `bun install`, typecheck/test, commit
   `package.json` files + `bun.lock` together.

## Consequences

- Cloud clones/builds are plain `bun install`; Workers Builds needs
  no extra secret or submodule handling.
- Upgrades are explicit, reviewable version bumps instead of
  submodule pointer moves; a bad shared release is rolled back by
  reverting the bump commit.
- Trade-off vs a registry: no semver range resolution — the URL is
  the pin. If/when the `@veltab` npm scope is claimed, publishing
  the same tarballs to npm and switching Cloud's specifiers to
  `^<version>` is a small, mechanical follow-up; the package
  metadata is already registry-ready.
