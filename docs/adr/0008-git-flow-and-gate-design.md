# ADR-0008: git-flow branching and a layered gate

Status: accepted (2026-12-14).

## Context

All work landed directly on `main`, and CI ran every job on every
push and pull request — including two container image builds on
one-line changes. Locally, `bun run check` always ran
`go test -race -count=1 ./...` (the `-count=1` flag disables Go's
test-result cache, so every package re-ran on every pass) and the
shared packages' `tsc --noEmit` typechecks kept no incremental
state.

## Decision

1. **Branching follows git-flow** (nvie), with `main` in the
   master role: `develop` integrates, `feature/*` branches from
   and returns to `develop`, `release/*` and `hotfix/*` follow
   the model. No direct pushes to `main` or `develop`. The
   release-tag workflows (`v*`, `pkg-v*`) are unchanged.
2. **CI triggers only at integration points**: pushes to
   `develop` / `main` / `release/**` / `hotfix/**`, and PRs
   targeting `develop` or `main`. Feature-branch pushes run no
   CI. Docs-only changes never trigger code CI. Concurrency is
   per-ref with `cancel-in-progress: true`.
3. **Jobs are layered**: a `fast` job (contract and UI rules,
   gofmt, go vet, shared-package typecheck, console tests) gates
   the heavy jobs (`go` full test run, `web` build, `images`).
   The trigger matrix lives in CONTRIBUTING.md.
4. **Two local gate modes, one step list** (`scripts/check.ts`):
   `bun run check` is the full gate (Go tests with `-count=1`);
   `bun run check:fast` runs the identical steps with Go's test
   cache enabled and incremental TypeScript typechecks
   (`tsc --incremental`, build info under `node_modules/.cache/`).

## Consequences

- Feature development is CI-free until a PR opens; heavy compute
  (full race test run, image builds) is spent only at integration
  points and only after cheap checks pass.
- `check:fast` trusts Go's test cache and tsc's incremental
  state. Both are keyed on file contents, so a stale pass is not
  possible; the full gate and CI still run everything cold
  (`-count=1`, fresh checkouts) before merge and release.
- The cloud repo (veltab/veltab-cloud, ADR-0021 there) adopts the
  same branching model, trigger matrix, and layering, so
  contributors see one workflow across both repos.
