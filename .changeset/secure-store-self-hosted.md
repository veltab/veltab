---
"@veltab/gateway": patch
"@veltab/console": patch
"@veltab/contract": patch
---

Secure store for the self-hosted edition: the shared gateway gains the VaultService (envelope-encrypted credential entries, TOTP, ask-gate, audited reveal) behind the same /v1/vaultEntries wire shape as the cloud edition, the MCP vault tools become real in both editions, and the shared console ships the full secure store page. User-visible copy renames Vault to Secure store （安全凭据） across all 8 locales.
