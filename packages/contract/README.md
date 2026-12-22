# @veltab/contract

Shared Veltab wire contract used by both editions: the profile
resource, the engine catalog (`src/engines.ts`), the guest (image)
contract (`src/guest.ts` — environment variables, ports, sidecar
API), the MCP tool surface, `feature-matrix.json`, conformance
cases, and the consistency check (`scripts/check.ts`).

This package is TypeScript source (no codegen). Both editions serve
`/v1` with these shapes and no other aliases. Released on npm under
`@veltab/*` (one version for all shared packages). AGPL-3.0-only.
