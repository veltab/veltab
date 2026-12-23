# 0035 — Managed API keys in the self-hosted edition

Status: accepted (2026-12-23).

## Context

The self-hosted server authenticated API and MCP callers with a
single static `API_KEY` environment variable: one all-powerful
secret, no name, no scope, no expiry, no revocation short of
rotating it for every caller at once, and no record of use. The
hosted edition has long had managed keys (multiple named keys
with role scope, browser scope, expiry, revocation, last-used
and usage stats); the open-source edition is the complete
product, so this belongs here too — only account/billing
machinery stays hosted-only.

## Decision

- A local key store (`apps/veltab/src/local/api-keys.ts`)
  persists keys in `api-keys.json` under DATA_DIR (atomic write,
  mode 0600). Only the SHA-256 hash of each key is stored; the
  plaintext (`vtb_` + 32 random bytes, base64url) is returned
  once at creation. Usage counters live in
  `api-key-usage.json` as hourly buckets, buffered in memory and
  flushed in bursts like the hosted edition.
- The wire surface matches the hosted edition: `POST/GET/PATCH/
  DELETE /v1/apiKeys`, the same resource fields (`apiKeys/<id>`,
  prefix, scope read|write|manage mapped to viewer|operator|
  admin, profileIds, expiresAt, lastUsedAt, revokeTime,
  calls24h, successRate, state) and the same list stats block.
  Key management requires an admin identity; key create/update/
  revoke/purge are audit-logged.
- The static `API_KEY` remains the bootstrap key: it still
  authenticates as admin and coexists with managed keys, so
  existing MCP/API callers are untouched. It is not listed as a
  managed key and its traffic is not metered.
- Browser scope is enforced in the shared gateway, not in
  edition code: `GatewayIdentity` gains an optional `profileIds`
  allow-list, and the profile routes and MCP tools reject
  out-of-scope browsers with `KEY_PROFILE_SCOPE_DENIED` (the
  hosted principal's semantics). Session callers and unscoped
  keys are unrestricted.
- The single-admin model stands: there is no local user
  management. Local session users keep their existing roles;
  managed keys carry their own role per key.
- The console surface is shared, not forked: a new `apiKeys`
  capability, an `apiKeys` client on the shared HTTP adapter,
  and `packages/console/src/api-keys-page.tsx`, modeled on the
  hosted page with strings in all 8 locales. The self-hosted
  console enables the capability and adds the page to its nav.
