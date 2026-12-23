# 0035 — Secure store in the self-hosted edition

Status: accepted (2026-12-23).

## Context

The secure store (credential vault) existed only in the cloud
edition: the shared console carried the capability flag and the
detail-page dialog, but the self-hosted server had no routes, no
storage, and its MCP tools answered "the vault is cloud-only".
The open-source edition is the complete product; the cloud adds
commercial services on top. A credential store is core product,
so the gap closed here rather than in the cloud direction.

User-facing name (2026-12-23): the feature is called
**安全凭据 / Secure store**. Internal identifiers (routes,
types, env names, the `vault:v1:` blob prefix) keep the
existing `vault` naming — they are not user-visible and renaming
them would be a gratuitous migration.

## Decision

- All domain logic lives once in `@veltab/gateway`
  (`VaultService`): validation, envelope encryption, the
  agent-use ask gate, TOTP, and reveal auditing. The REST
  routes (`/v1/vaultEntries`, same wire shape as the cloud
  edition) and the MCP tools both call the service, so the
  gate and the audit cannot drift between channels.
- Encryption is the cloud mechanism, unchanged: AES-256-GCM
  envelope — a fresh random 32-byte data key per entry wraps
  the secret payload; the data key is wrapped by a 32-byte
  master key. Stored blobs (`vault:v1:`) are interchangeable
  between editions. There is no plaintext fallback: a missing
  or malformed master key makes every secure store endpoint
  `UNAVAILABLE` (`VAULT_NOT_CONFIGURED`).
- Master key source for the self-hosted server, in precedence
  order:
  1. `VAULT_MASTER_KEY` (base64 of exactly 32 bytes) when set.
     A malformed value fails closed — no fallback to the file,
     because the operator named a key explicitly.
  2. `DATA_DIR/vault.key`: generated on first start (32 random
     bytes, base64, mode 0600) and loaded on every later start —
     the same first-boot seeding pattern as the admin user in
     `LocalAuth`. Zero-config installs get a working store;
     the key file is part of the data-dir backup set, and
     losing it makes existing entries undecryptable by design.
- Storage is edition code: `apps/veltab/src/local` persists
  entry records (metadata + sealed payload only) in
  `DATA_DIR/vault.json` with the registry's atomic-write 0600
  pattern. Plaintext secrets never reach disk, logs, or audit
  detail — audit rows carry entry id, site, and profile id only.
- Reveal and TOTP are write-grade: viewer principals are
  refused, every reveal/totp writes an audit row, and "ask"
  entries refuse API-key and MCP callers
  (`VAULT_APPROVAL_REQUIRED`, denial audited) — approval is the
  owner flipping the entry to "auto" in the console.
- The shared console gains the full secure store page
  (`@veltab/console/vault-page`); the self-hosted console host
  declares `vault: true` and adds the page to its sidebar nav.

## Consequences

- Self-hosted and cloud serve the same secure store wire
  contract; the shared console and MCP surface do not fork.
- Backups of a self-hosted install must include `vault.key`
  alongside `vault.json`; restoring one without the other
  leaves entries undecryptable (surfaced as a decrypt error,
  never silent data loss of the metadata).
- The cloud edition keeps its own tenant-scoped implementation
  (per-user rows, profile-scoped API keys) behind the same
  wire shape; converging it onto `VaultService` is a separate,
  later decision.
