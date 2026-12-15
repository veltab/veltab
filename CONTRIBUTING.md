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

This repo is trunk-based: `main` is the only long-lived branch.
See ADR-0010 (branching) and ADR-0008 (gate design).

- `main` — production, always deployable. No direct pushes to
  `main`; changes arrive by pull request.
- Work branches (`feature/<short-slug>`, `fix/<slug>`,
  `chore/<slug>`) — cut from `main`, developed in a dedicated git
  worktree, and merged back to `main` by PR.
- There is no `develop` and no standing `release/*` / `hotfix/*`.
  Production emergencies take the same flow as everything else:
  branch from `main`, PR, merge.
- Merging finishes the job: delete the branch locally and
  remotely, then verify remote `main` = local `main` = the
  latest release state (release tags are cut from `main`).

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
| push to `main` | ✅ | ✅ |
| PR targeting `main` | ✅ | ✅ |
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

## Pull requests

Every PR description follows `.github/pull_request_template.md`.
Three sections are mandatory for any change that alters runtime
behavior:

- **失败形态 (failure mode)** — what a user or the system sees
  when this change breaks, stated as concrete symptoms, not
  "might error".
- **发现方式 (detection)** — what notices first: monitoring,
  alerting, health checks, self-checks, CI, or user reports.
  "Nothing would notice" is an acceptable answer only when the
  PR also says what was added to close the gap, or why the
  blind spot is accepted.
- **数据与回滚 (data & rollback)** — whether the change carries
  a data migration or another hard-to-reverse operation, and
  what the rollback path is.

Pure documentation, copy, comment, test-only, and formatting
changes write 不适用 in all three sections; anything touching
production code paths, configuration, migrations, images,
deployment, or node/agent behavior fills them in. A PR missing
a required section does not merge.

Why: the 2026-12-15 incident chain on the first production
node — an agent upgrade stopping a user's running browser
container, a leftover probe container wedging Docker until the
whole VM was restarted — broke inside our own release and
verification actions and was found late. The model fix is the
cloud repo's ADR-0040 (migration/deploy linkage): the guard
states its failure mode (production answers 503
SCHEMA_MIGRATION_PENDING) and its detection path (healthz turns
red, the monitor pages a human) inside the design itself.
New mechanisms ship with the same two answers written down
in the PR.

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
