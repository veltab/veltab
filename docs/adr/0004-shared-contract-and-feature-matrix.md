# ADR-0004: Shared contract, feature matrix, conformance

Status: accepted, 2026-12-13.

The open-source edition (this repo) and Veltab Cloud
(`veltab/veltab-cloud`, which vendors this repo as
`vendor/veltab`) must offer the same product surface. Hand-syncing
two implementations drifted repeatedly (MCP schemas, seed rules,
error shapes, defaults), so parity is now mechanical, not
aspirational. The same ADR is mirrored in the Cloud repo.

## Shared layer (maximized, lives in this repo)

- `packages/console` (`@veltab/console`): i18n (8 locales),
  locale/timezone/language selects, `ConfirmDialog`, toast,
  shell CSS and design tokens. Plain CSS on `--vt-*` variables so
  both apps render identically.
- `packages/contract` (`@veltab/contract`): the API/MCP contract.

Cloud consumes both through the `vendor/veltab` submodule and bun
workspaces; the open-source web app consumes them by path.

## Contract (single definition)

`packages/contract/contract.json` is the source of truth for:

- the 22 MCP tools (names, descriptions, parameter schemas),
- canonical profile resource fields and each edition's wire names,
- the AIP-193 error shape and status map,
- defaults (lease 10 min, idle stop 30 min, seed range
  [1, 2^31), screenshot JPEG quality 55, takeover default watch),
- lease/takeover, name-uniqueness, seed, and create-start
  semantics.

`packages/contract/scripts/generate.mjs` generates the TypeScript
view (`packages/contract/src/index.ts`, used by Cloud) and the Go
view (`internal/contract/contract.go`, used by this binary).
Generated files are committed; CI fails when they are stale.
Neither edition hand-writes MCP schemas, defaults, or error maps
anymore.

## Feature matrix

`docs/feature-matrix.json` registers every user-facing feature
with `oss` and `cloud` status: `done` (with a code evidence
string), `na` (reason required), or `planned` (note required).
`packages/contract/scripts/check.mjs` verifies the matrix against
the code of whichever editions it is given, plus MCP surface and
i18n key alignment. Both repos run it in CI; inconsistency is a
red build.

Edition-specific by design (recorded `na` in the matrix):

- Cloud only: multi-account auth (email/password, OAuth, OTP,
  activation, reset), billing/plans/metering/quotas, platform
  admin, BYO nodes, Cloudflare Containers backend, per-profile
  idle/snapshot scheduling, API keys, notify webhook.
- Open source only: single admin (`ADMIN_PASSWORD`), local Docker
  profile containers, unmetered operation on own hardware.

## Conformance

`packages/contract/conformance/cases.json` holds shared
request→expectation cases (seed validation, name uniqueness,
AIP-193 error shape, takeover default watch, lease default idle,
MCP create/list, backup-import rejection, idle default). This
repo runs them in `internal/httpapi/conformance_test.go`
(httptest); Cloud runs the identical file in
`apps/api/test/conformance.test.ts`. Per-edition wire-shape
differences are explicit `expectOss`/`expectCloud` overrides,
mirroring the field mapping in the contract.

## Adding a feature

1. Register it in `docs/feature-matrix.json` for both editions
   (`planned` where not yet built, `na` + reason where it must
   never exist).
2. Extend `contract.json` if it touches MCP, profile fields,
   defaults, or errors; regenerate and commit the generated
   files.
3. Add or extend conformance cases for the shared behavior.
4. Implement in both editions (or land one side as `planned` with
   the matrix saying so), update the matrix to `done` with
   evidence, and let CI prove it.
5. Cloud then bumps the `vendor/veltab` submodule.

## Consequences

- Drift becomes a CI failure instead of a user-visible surprise.
- The open-source error shape changed from `{error: "…"}` to the
  AIP-193 shape Cloud already used; the bundled console accepts
  both, and Cloud's node-error translation already handled both.
- Explicit `seed: 0` is now rejected in both editions (absent
  seed still means random), and duplicate profile names are
  `409 ALREADY_EXISTS` with reason `PROFILE_NAME_EXISTS`
  everywhere.
