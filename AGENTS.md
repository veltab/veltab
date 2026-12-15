# AGENTS.md — Working agreement

Production-grade open-source software, not a demo. AGPL-3.0 with
commercial dual licensing.

## Branching (hard rule — read before any branch, commit, or push)

This repo is trunk-based; `main` is the only long-lived branch
(ADR-0010; gate design in ADR-0008). Full model, trigger
matrix, and gate design: CONTRIBUTING.md "Branching and
checks". The short version:

- `main` = production, always deployable. No direct pushes to
  `main`; changes arrive by pull request.
- Every change is developed in its own git worktree on a
  short-lived branch cut from `main` (`feature/*`, `fix/*`,
  `chore/*`) and returns to `main` by PR. There is no `develop`
  and no standing `release/*` / `hotfix/*`.
- On merge, delete the branch locally and remotely, and verify
  remote `main` = local `main` = the latest release state
  before calling the work done.
- **Pushing a work branch triggers no CI.** CI runs on pushes
  to `main` and on PRs targeting `main` — layered: the `fast`
  job (contract, UI rules, gofmt, go vet, shared-package
  typecheck, console tests) gates the heavy jobs (`go`, `web`,
  `images`). Do not "fix" a quiet work branch by widening CI
  triggers.
- Gates: `bun run check` is the full gate (Go tests with
  `-count=1`); `bun run check:fast` is the daily gate (cached Go
  tests, incremental typecheck). Release tags (`v*`, `pkg-v*`)
  and their workflows are outside this model and unchanged.

## Rules

1. Every session ends with commit + push.
2. Go style: gofmt, small packages named by domain noun, no
   `utils`/`core`/`common`/`helpers` packages. Errors wrapped with
   context; no panics in request paths.
3. Third-party first where a maintained library exists; stdlib
   where Go idiom prefers it. Justify new dependencies.
4. APIs follow Google AIP resource style where practical.
5. Decisions get an ADR in docs/adr; specs in docs/specs; plans
   in docs/plans; standards in docs/standard.
6. Security boundaries: profile containers publish no ports;
   tenant/user input never reaches the Docker API unvalidated;
   secrets never logged.
7. Tests for lease, auth, store, and geo parsing are mandatory.
8. PR descriptions follow `.github/pull_request_template.md`:
   any change altering runtime behavior fills in 失败形态 /
   发现方式 / 数据与回滚； pure docs, copy, or test-only
   changes write 不适用. Missing sections do not merge.
   Rationale: CONTRIBUTING.md "Pull requests".

## UI rules

1. Base components come from the shadcn CLI only (`packages/ui`,
   see its README). Never hand-write a base component; missing one?
   `bun x shadcn@latest add <name>` in `packages/ui`. If the CLI or
   registry fails, report the blocker instead of substituting.
2. Shared console UI lives in `packages/console`, composed from
   `@veltab/ui` components (`@veltab/ui/components/ui/*`,
   `@veltab/ui/lib/utils`) and consumed by both editions through
   the `BrowserAdapter` contract — edition differences are
   capabilities, not forks. Apps keep only auth, routing, and
   edition-specific pages.
3. No raw color values and no bare controls (`<button>`, `<input>`,
   …) in `apps/web` or `packages/console`; use semantic utilities
   or `--vt-*` tokens from `packages/ui/src/globals.css`, the
   single token source. Enforced by `bun scripts/check-ui.mjs`
   in CI.
4. Copy is concise, direct verbs (观看 / 接管 / 启动 / 停止);
   labels and one short hint at most. New strings go into all 8
   locales in `packages/console/src/i18n` in the same change.
5. lucide-react version is unified across `packages/ui`,
   `packages/console`, and `apps/web` (Cloud tracks the same
   major).
