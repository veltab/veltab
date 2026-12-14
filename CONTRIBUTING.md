# Contributing to Veltab

Thank you for your interest in contributing to **Veltab**!

## Development Setup

### Prerequisites
- Go 1.25+
- Bun 1.2+ (for the embedded web UI under `apps/web`)
- Docker Engine (for running browser profile containers)

### Quick start

```bash
bun run setup   # install web/UI dependencies
bun run dev     # Go agent on :8080 + Vite on :5173 with hot reload
                # sign in at http://localhost:5173 with the dev password
bun run check   # the full gate, locally (mirrors CI's check jobs)
bun run check:fast  # the daily gate (cached Go tests, incremental typecheck)
                # also: dev:api, dev:web, fmt, test, build:web (see package.json)
```

`bun run dev` stores state in `./.dev-data` (override with `DEV_DATA=`,
`DEV_PASSWORD=`). Rebuild the embedded UI with `bun run build:web` (frozen installs, same as CI) and
commit `internal/webui/dist` if the UI changed.

## Branching and checks

This repo follows the git-flow model (nvie), with `main` in the
master role. See ADR-0008.

- `main` — production, always deployable. Merges arrive from
  `release/*` and `hotfix/*` only.
- `develop` — integration. All feature work lands here first via
  pull request.
- `feature/<short-slug>` — branched from `develop`, merged back to
  `develop` by PR (fixes/chores: `fix/<slug>` / `chore/<slug>`,
  same flow).
- `release/<version>` — branched from `develop` to cut a release;
  merges to `main` (tagged) and back to `develop`.
- `hotfix/<short-slug>` — branched from `main`; merges to `main`
  (tagged) and back to `develop` (or the open `release/*`).

No direct pushes to `main` or `develop`; changes arrive by PR.
Release tags (`v*`, `pkg-v*`) and their workflows are unchanged
by this model.

### CI triggers

Jobs are layered: `fast` (contract and UI rules, gofmt, go vet,
shared-package typecheck, console tests) gates the heavy jobs
(`go` full test run, `web` build, `images`). Concurrency is
grouped per ref with `cancel-in-progress: true` — a new push
cancels the previous run on that branch. Docs-only changes
(`**/*.md`, `docs/**`, `LICENSE`, `NOTICE`) never trigger code CI.

| Event | `fast` | `go` / `web` / `images` |
| --- | --- | --- |
| push to `feature/*` / `fix/*` / `chore/*` | — | — |
| push to `develop` | ✅ | ✅ |
| push to `main` | ✅ | ✅ |
| push to `release/**` / `hotfix/**` | ✅ | ✅ |
| PR targeting `develop` or `main` | ✅ | ✅ |
| PR targeting anything else | — | — |
| docs-only change (any of the above) | — | — |

### Gates

- `bun run check` — the full gate: gofmt, go vet,
  `go test -race -count=1`, UI rules, contract checks, console
  tests, web typecheck. This mirrors CI's check jobs and must
  pass before a PR merges. (CI additionally builds the container
  images and verifies the committed `internal/webui/dist`; those
  are deploy checks, not part of the local gate.)
- `bun run check:fast` — the daily gate: the same steps, but Go
  tests keep the test-result cache (unchanged packages are not
  re-run) and the TypeScript typechecks are incremental
  (`tsc --incremental`, build info under `node_modules/.cache/`).
- Test layers: Go tests and console tests are the unit layer —
  in-process, with external systems faked (e.g. the Docker API is
  served by an in-process fake on a unix socket). Anything needing
  a real Docker daemon or a real browser container is an
  integration check and belongs to the CI `images` layer, not to
  `go test`.

## Guidelines
- Keep Go packages small and domain-oriented (avoid generic `utils`/`helpers` packages).
- Never publish host ports from browser profile containers; keep the agent bound to loopback (`127.0.0.1:8080`) behind a tunnel.
- Never log secrets (`ADMIN_PASSWORD`, `API_KEY`, `CLOUD_NODE_KEY`, proxy credentials, or VNC passwords).
- Include tests for auth, lease, store, proxy validation, and security-sensitive changes.
- By submitting a pull request, you agree that your contributions will be licensed under the repository's license (AGPL-3.0).

### Hooks and devcontainer

`bun install` at the repo root installs a pre-commit hook
(gofmt, go vet, UI rules on staged files). `.devcontainer/` gives
VS Code / Codespaces a ready Go + Bun + Docker environment; ports
8080 and 5173 are forwarded, then run `bun run dev`.
