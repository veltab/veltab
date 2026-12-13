# AGENTS.md — Working agreement

Production-grade open-source software, not a demo. AGPL-3.0 with
commercial dual licensing.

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
