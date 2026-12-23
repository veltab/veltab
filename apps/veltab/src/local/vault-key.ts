/**
 * Secure store master key resolution for the self-hosted
 * server (see the secure store ADR in docs/adr).
 *
 * Precedence:
 * 1. `VAULT_MASTER_KEY` (base64 of exactly 32 bytes) when set.
 *    A malformed value fails closed — the store is unavailable,
 *    never a silent fallback to another key.
 * 2. `DATA_DIR/vault.key`: generated on first start (32 random
 *    bytes, base64, file mode 0600) and loaded on every later
 *    start, the same first-boot seeding pattern as the admin
 *    user in LocalAuth.
 *
 * Losing the key makes existing entries undecryptable by
 * design; the key file is part of the data dir backup set.
 */

import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { parseVaultMasterKey } from "@veltab/gateway";

export function resolveVaultMasterKey(input: {
  envValue: string;
  dataDir: string;
}): Uint8Array | null {
  if (input.envValue) {
    return parseVaultMasterKey(input.envValue);
  }
  const keyPath = join(input.dataDir, "vault.key");
  if (existsSync(keyPath)) {
    return parseVaultMasterKey(readFileSync(keyPath, "utf8"));
  }
  const key = new Uint8Array(randomBytes(32));
  mkdirSync(input.dataDir, { recursive: true });
  try {
    const fd = openSync(keyPath, "wx", 0o600);
    try {
      writeSync(fd, Buffer.from(Buffer.from(key).toString("base64"), "utf8"));
    } finally {
      closeSync(fd);
    }
    return key;
  } catch {
    // Lost a creation race (or a read-only data dir): read back
    // whatever is there; null keeps the store unavailable rather
    // than split-brained under two keys.
    if (existsSync(keyPath)) {
      return parseVaultMasterKey(readFileSync(keyPath, "utf8"));
    }
    return null;
  }
}
