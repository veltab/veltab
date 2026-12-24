/**
 * Notify webhook sealing key resolution for the self-hosted
 * server.
 *
 * The signing secret used to be sealed under a key derived from
 * the server's own credentials (ADMIN_PASSWORD + API key), so
 * rotating either credential silently orphaned the stored
 * secret: deliveries went out unsigned while the settings still
 * reported a configured secret. The vault solved the same
 * problem with a data-dir key file (see vault-key.ts); the
 * notify secret now gets the same treatment:
 *
 * `DATA_DIR/notify.key`: generated on first start (32 random
 * bytes, base64, file mode 0600) and loaded on every later
 * start. Credential rotation no longer touches the sealing key
 * at all. The key file is part of the data dir backup set;
 * losing it makes the stored secret undecryptable, which the
 * NotifyWebhook surfaces loudly instead of failing silently.
 */

import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";

/** The resolved 32-byte sealing key, or null when unavailable. */
export function resolveNotifyKey(input: { dataDir: string }): Buffer | null {
  const keyPath = join(input.dataDir, "notify.key");
  if (existsSync(keyPath)) {
    return parseNotifyKey(readFileSync(keyPath, "utf8"));
  }
  const key = randomBytes(32);
  mkdirSync(input.dataDir, { recursive: true });
  try {
    const fd = openSync(keyPath, "wx", 0o600);
    try {
      writeSync(fd, Buffer.from(key.toString("base64"), "utf8"));
    } finally {
      closeSync(fd);
    }
    return key;
  } catch {
    // Lost a creation race (or a read-only data dir): read back
    // whatever is there; null keeps the caller on its fallback
    // rather than split-brained under two keys.
    if (existsSync(keyPath)) {
      return parseNotifyKey(readFileSync(keyPath, "utf8"));
    }
    return null;
  }
}

function parseNotifyKey(text: string): Buffer | null {
  const key = Buffer.from(text.trim(), "base64");
  return key.length === 32 ? key : null;
}
