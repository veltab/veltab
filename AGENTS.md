# AGENTS.md — Working agreement

Production-grade open-source software, not a demo. AGPL-3.0 with
commercial dual licensing.

## Branching (hard rule — read before any branch, commit, or push)

This repo is trunk-based; `main` is the only long-lived branch.
Full model, trigger matrix, and gate design: CONTRIBUTING.md
"Branching and checks". The short version:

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
  to `main` and on PRs targeting `main`. Do not "fix" a quiet
  work branch by widening CI triggers.
- Gates: `bun run check` is the full gate; `bun run check:fast`
  is the daily gate. Never re-inline gate steps into workflows.

## Rules

1. Every session ends with commit + push.
2. TypeScript everywhere (ADR-0029). Google code style, mapped
   onto oxfmt/oxlint; format before committing. Small modules
   named by domain noun — banned names: `utils`, `core`,
   `common`, `helpers`, `lib`, `misc`, `shared`.
3. Third-party first where a maintained library exists; platform
   APIs where the platform is the right tool (`node:*` only in
   edition adapters, never in `packages/*`). Justify new
   dependencies.
4. APIs follow Google AIP resource style (`/v1`, standard
   methods, `:verb` custom methods, AIP-193 errors). Both
   editions serve the shared wire contract only — no edition
   aliases.
5. Decisions get an ADR in docs/adr (new files only — never edit
   a decided ADR, supersede it); specs in docs/specs; plans in
   docs/plans; standards in docs/standard.
6. Security boundaries: profile containers publish no host
   ports; profile input never reaches the container runtime
   unvalidated; secrets never logged.
7. Tests for the domain ports (lease, auth, store, geo parsing)
   are mandatory; every `BrowserHost` implementation passes
   `hostContractTests`.
8. Shared packages release through Changesets (ADR-0034); npm
   publishing happens only by merging the Version Packages PR.
9. PR descriptions follow `.github/pull_request_template.md`:
   any change altering runtime behavior fills in 失败形态 /
   发现方式 / 数据与回滚； pure docs, copy, or test-only
   changes write 不适用. Missing sections do not merge.
10. Content boundary: this repo holds only the open-source
    product itself — its code, docs, decisions, specs, and
    plans. Decisions, specs, plans, and operational records
    whose subject is the hosted cloud/backend product live in
    the private cloud repo or the private workspace, never
    here. When a decision spans both products, this repo
    records only the open-source side's own mechanism.

## Layout

| Path | What |
| --- | --- |
| `apps/web` | Console host (Vite + React SPA): auth, routing, edition composition |
| `apps/veltab` | Self-hosted server (Node 24): DockerHost adapter + local auth/store/audit |
| `packages/contract` | Wire contract: profile resource, engines, guest contract, MCP tools, feature matrix |
| `packages/host` | Host ports (Runtime/Channel/ProfileData), sidecar client, FakeHost, contract tests |
| `packages/browser` | Domain: profile model, engine + proxy registries, session policies, BrowserService |
| `packages/gateway` | Hono /v1 routes, MCP endpoint, stream proxies |
| `packages/console` | Shared console UI both editions mount |
| `packages/ui` | shadcn components + Veiled Tab tokens |
| `image/browser` | The one browser image line (chromium/firefox + sidecar) |
| `kasm-client` | Forked KasmVNC web client (MPL-2.0), baked into the image |
| `deploy` | Compose + install assets |
| `scripts` | Bun-run gate/dev scripts |

## UI rules

1. Base components come from the shadcn CLI only (`packages/ui`,
   see its README). Never hand-write a base component; missing one?
   `bun x shadcn@latest add <name>` in `packages/ui`. If the CLI or
   registry fails, report the blocker instead of substituting.
2. Shared console UI lives in `packages/console`, composed from
   `@veltab/ui` components and consumed by both editions through
   the `BrowserAdapter` contract (`packages/console/http-adapter` is
   the only adapter implementation; editions supply capability
   flags) — edition differences are capabilities, not forks.
   Apps keep only auth, routing, and edition-specific pages.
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
6. Engine names in any user-facing surface are `Chromium` /
   `Firefox` only (ADR-0031). Upstream project names never appear
   in API values, copy, locales, docs, or image tags.
