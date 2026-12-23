/**
 * The local proxy library: a JSON-file store under DATA_DIR
 * (proxies.json, atomic 0600 writes — the JsonProfileStore pattern)
 * plus the at-rest codec for proxy URIs.
 *
 * Encryption: the same envelope as the hosted edition
 * (`enc:v2:<base64url iv>.<base64url ciphertext||tag>`, AES-256-GCM,
 * key = SHA-256("veltab-proxy-uri:" + secret)), so the format is
 * not edition-specific. The secret is a generated 32-byte key kept
 * in DATA_DIR/proxy-encryption.key (0600, load-or-create — the
 * NodeLink identity pattern), deliberately NOT derived from
 * ADMIN_PASSWORD / API_KEY: rotating the login credentials must
 * not orphan every stored proxy. Losing the key file makes stored
 * URIs undecryptable; tests then surface that as a failed status /
 * lastError on the entry, and the entry can be re-entered.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { ProxyRecord, ProxyStore } from "@veltab/gateway";

const KEY_FILE = "proxy-encryption.key";
const ENC_PREFIX = "enc:v2:";

interface ProxyRegistry {
  proxies: ProxyRecord[];
}

export class JsonProxyStore implements ProxyStore {
  private readonly registryPath: string;
  private proxies = new Map<string, ProxyRecord>();

  constructor(dataDir: string) {
    this.registryPath = join(dataDir, "proxies.json");
    mkdirSync(dataDir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!existsSync(this.registryPath)) return;
    try {
      const registry = JSON.parse(readAll(this.registryPath)) as ProxyRegistry;
      this.proxies = new Map((registry.proxies ?? []).map((proxy) => [proxy.id, proxy]));
    } catch {
      // Corrupt registry: keep it on disk for forensics, start empty.
      try {
        renameSync(this.registryPath, `${this.registryPath}.corrupt`);
      } catch {
        // Ignore.
      }
      this.proxies = new Map();
    }
  }

  private save(): void {
    const payload = JSON.stringify({ proxies: [...this.proxies.values()] }, null, 2);
    writeAtomic(this.registryPath, payload);
  }

  async list(): Promise<ProxyRecord[]> {
    return [...this.proxies.values()];
  }

  async get(id: string): Promise<ProxyRecord | null> {
    return this.proxies.get(id) ?? null;
  }

  async add(record: ProxyRecord): Promise<void> {
    this.proxies.set(record.id, record);
    this.save();
  }

  async update(record: ProxyRecord): Promise<void> {
    this.proxies.set(record.id, record);
    this.save();
  }

  async remove(id: string): Promise<void> {
    this.proxies.delete(id);
    this.save();
  }
}

/** AES-256-GCM codec for proxy URIs at rest (cloud-identical envelope). */
export class ProxyUriCodec {
  private readonly key: Buffer;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    const keyPath = join(dataDir, KEY_FILE);
    let secret = "";
    if (existsSync(keyPath)) {
      secret = readFileSync(keyPath, "utf8").trim();
    }
    if (!secret) {
      secret = randomBytes(32).toString("base64");
      writeAtomic(keyPath, secret);
    }
    this.key = createHash("sha256").update(`veltab-proxy-uri:${secret}`).digest();
  }

  async encryptUri(plaintext: string): Promise<string> {
    if (plaintext.startsWith(ENC_PREFIX)) return plaintext;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return `${ENC_PREFIX}${iv.toString("base64url")}.${ciphertext.toString("base64url")}`;
  }

  /** Decrypts a stored URI; legacy plaintext rows pass through. */
  async decryptUri(stored: string): Promise<string | null> {
    if (!stored) return null;
    if (!stored.startsWith(ENC_PREFIX)) return stored;
    try {
      const payload = stored.slice(ENC_PREFIX.length);
      const dot = payload.indexOf(".");
      if (dot === -1) return null;
      const iv = Buffer.from(payload.slice(0, dot), "base64url");
      const data = Buffer.from(payload.slice(dot + 1), "base64url");
      if (data.length <= 16) return null;
      const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
      decipher.setAuthTag(data.subarray(data.length - 16));
      const plain = Buffer.concat([
        decipher.update(data.subarray(0, data.length - 16)),
        decipher.final(),
      ]);
      return plain.toString("utf8");
    } catch {
      return null;
    }
  }
}

function writeAtomic(path: string, content: string): void {
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, Buffer.from(content, "utf8"));
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

function readAll(path: string): string {
  const size = statSync(path).size;
  const buffer = Buffer.alloc(size);
  const fd = openSync(path, "r");
  try {
    let offset = 0;
    while (offset < size) {
      offset += readSync(fd, buffer, offset, size - offset, offset);
    }
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8");
}
