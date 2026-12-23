/**
 * Managed API keys for the self-hosted server: multiple named
 * keys with a role scope, an optional browser (profile) scope,
 * expiry, revocation, last-used tracking, and hourly call/error
 * counters — the local counterpart of the cloud apiKeys tables.
 *
 * Only the SHA-256 hash of a key is stored; the plaintext is
 * returned once at creation. Keys live in api-keys.json and the
 * usage buckets in api-key-usage.json under DATA_DIR, both
 * written atomically with owner-only permissions. The static
 * API_KEY environment variable stays as the bootstrap key and is
 * not part of this store (see local/auth.ts).
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { Role } from "./auth";

/** Minimum gap between lastUsedAt writes for one key (cloud parity). */
export const API_KEY_LAST_USED_WRITE_INTERVAL_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 3_600_000;
const USAGE_RETENTION_MS = 48 * HOUR_MS;
const FLUSH_DELAY_MS = 1000;

export interface ApiKeyRecord {
  id: string;
  displayName: string;
  /** First 12 characters of the plaintext ("vtb_" + 8), for display. */
  prefix: string;
  /** SHA-256 hex of the full plaintext key. */
  keyHash: string;
  role: Role;
  /** Browser scope: empty = every browser. */
  profileIds: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ApiKeyUsageBucket {
  id: string;
  keyId: string;
  /** ISO string of the hour start. */
  hourStart: string;
  calls: number;
  errors: number;
  lastSource: string;
  updatedAt: string;
}

interface KeysFile {
  keys: ApiKeyRecord[];
}

interface UsageFile {
  buckets: ApiKeyUsageBucket[];
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Caller label for usage stats, from request headers (cloud parity). */
export function apiKeySourceLabel(headers: Headers): string {
  const explicit = headers.get("x-veltab-source")?.trim();
  if (explicit) return explicit.slice(0, 60);
  const ua = (headers.get("user-agent") ?? "").trim().toLowerCase();
  if (!ua) return "api";
  if (ua.includes("claude")) return "claude-mcp-agent";
  if (ua.includes("mcp")) return "mcp-client";
  if (ua.includes("playwright")) return "playwright";
  if (ua.includes("curl")) return "curl";
  if (ua.includes("python")) return "python";
  if (ua.includes("node") || ua.includes("undici") || ua.includes("bun")) {
    return "node-sdk";
  }
  if (ua.includes("mozilla")) return "browser";
  const token = ua.split(/[\s/;()]+/)[0] ?? "";
  return token ? token.slice(0, 40) : "api";
}

export class ApiKeyStore {
  private readonly keysPath: string;
  private readonly usagePath: string;
  private keys: ApiKeyRecord[] = [];
  private buckets = new Map<string, ApiKeyUsageBucket>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private usageDirty = false;

  constructor(dataDir: string) {
    this.keysPath = join(dataDir, "api-keys.json");
    this.usagePath = join(dataDir, "api-key-usage.json");
    mkdirSync(dataDir, { recursive: true });
    this.loadKeys();
    this.loadUsage();
  }

  // -- persistence -------------------------------------------------

  private loadKeys(): void {
    if (!existsSync(this.keysPath)) return;
    try {
      const file = JSON.parse(readAll(this.keysPath)) as KeysFile;
      this.keys = file.keys ?? [];
    } catch {
      this.keys = [];
    }
  }

  private saveKeys(): void {
    writeJsonAtomic(this.keysPath, { keys: this.keys } satisfies KeysFile);
  }

  private loadUsage(): void {
    if (!existsSync(this.usagePath)) return;
    try {
      const file = JSON.parse(readAll(this.usagePath)) as UsageFile;
      const cutoff = Date.now() - USAGE_RETENTION_MS;
      for (const bucket of file.buckets ?? []) {
        if (Date.parse(bucket.hourStart) >= cutoff) {
          this.buckets.set(bucket.id, bucket);
        }
      }
    } catch {
      this.buckets = new Map();
    }
  }

  private saveUsage(): void {
    const cutoff = Date.now() - USAGE_RETENTION_MS;
    for (const [id, bucket] of this.buckets) {
      if (Date.parse(bucket.hourStart) < cutoff) this.buckets.delete(id);
    }
    writeJsonAtomic(this.usagePath, {
      buckets: [...this.buckets.values()],
    } satisfies UsageFile);
    this.usageDirty = false;
  }

  // -- key lifecycle -------------------------------------------------

  create(input: {
    displayName: string;
    role: Role;
    profileIds: string[];
    expiresAt: Date | null;
  }): { record: ApiKeyRecord; plaintext: string } {
    const secret = randomBytes(32).toString("base64url");
    const plaintext = `vtb_${secret}`;
    const now = new Date().toISOString();
    const record: ApiKeyRecord = {
      id: `key_${randomUUID().replaceAll("-", "")}`,
      displayName: input.displayName,
      prefix: plaintext.slice(0, 12),
      keyHash: sha256Hex(plaintext),
      role: input.role,
      profileIds: input.profileIds,
      expiresAt: input.expiresAt?.toISOString() ?? null,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.keys.push(record);
    this.saveKeys();
    return { record, plaintext };
  }

  list(includeRevoked: boolean): ApiKeyRecord[] {
    return this.keys
      .filter((key) => includeRevoked || !key.revokedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(id: string): ApiKeyRecord | null {
    return this.keys.find((key) => key.id === id) ?? null;
  }

  update(
    id: string,
    patch: Partial<Pick<ApiKeyRecord, "displayName" | "role" | "profileIds" | "expiresAt">>,
  ): ApiKeyRecord | null {
    const record = this.get(id);
    if (!record) return null;
    Object.assign(record, patch, { updatedAt: new Date().toISOString() });
    this.saveKeys();
    return record;
  }

  revoke(id: string): ApiKeyRecord | null {
    const record = this.get(id);
    if (!record) return null;
    if (!record.revokedAt) {
      record.revokedAt = new Date().toISOString();
      record.updatedAt = record.revokedAt;
      this.saveKeys();
    }
    return record;
  }

  purge(id: string): boolean {
    const index = this.keys.findIndex((key) => key.id === id);
    if (index === -1) return false;
    this.keys.splice(index, 1);
    this.saveKeys();
    return true;
  }

  // -- authentication ------------------------------------------------

  /**
   * Resolve a plaintext key to its record for authentication:
   * null when unknown, revoked, or expired. Maintains lastUsedAt
   * at most once per key per 5 minutes (display metadata only).
   */
  resolve(plaintext: string): ApiKeyRecord | null {
    const record = this.peek(plaintext);
    if (!record) return null;
    const now = Date.now();
    if (
      !record.lastUsedAt ||
      now - Date.parse(record.lastUsedAt) >= API_KEY_LAST_USED_WRITE_INTERVAL_MS
    ) {
      record.lastUsedAt = new Date(now).toISOString();
      this.saveKeys();
    }
    return record;
  }

  /** Resolve without side effects (usage accounting, diagnostics). */
  peek(plaintext: string): ApiKeyRecord | null {
    if (!plaintext.startsWith("vtb_")) return null;
    const keyHash = sha256Hex(plaintext);
    const record = this.keys.find((key) => key.keyHash === keyHash) ?? null;
    if (!record || record.revokedAt) return null;
    if (record.expiresAt && Date.parse(record.expiresAt) < Date.now()) {
      return null;
    }
    return record;
  }

  /** The managed key behind a request's Bearer token, if any. */
  peekBearer(headers: Headers): ApiKeyRecord | null {
    const authorization = headers.get("authorization") ?? "";
    if (!authorization.startsWith("Bearer ")) return null;
    return this.peek(authorization.slice("Bearer ".length).trim());
  }

  // -- usage accounting ------------------------------------------------

  /** Buffer one call; flushed to disk in ~1s bursts, never blocking. */
  recordUsage(keyId: string, source: string, isError: boolean, at = Date.now()): void {
    const hourStart = new Date(Math.floor(at / HOUR_MS) * HOUR_MS).toISOString();
    const id = `${keyId}:${hourStart}`;
    const existing = this.buckets.get(id);
    if (existing) {
      existing.calls += 1;
      existing.errors += isError ? 1 : 0;
      existing.lastSource = source;
      existing.updatedAt = new Date(at).toISOString();
    } else {
      this.buckets.set(id, {
        id,
        keyId,
        hourStart,
        calls: 1,
        errors: isError ? 1 : 0,
        lastSource: source,
        updatedAt: new Date(at).toISOString(),
      });
    }
    this.usageDirty = true;
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flushUsage();
      }, FLUSH_DELAY_MS);
      this.flushTimer.unref?.();
    }
  }

  /** Persist buffered usage now (the list endpoint flushes before reading). */
  flushUsage(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.usageDirty) this.saveUsage();
  }

  /** Aggregated last-24h usage: per key, plus the stats block totals. */
  usage24h(): {
    byKey: Map<string, { calls: number; errors: number }>;
    calls: number;
    errors: number;
    recentSource: string | null;
    recentSourceAt: string | null;
  } {
    const since = Date.now() - DAY_MS;
    const byKey = new Map<string, { calls: number; errors: number }>();
    let calls = 0;
    let errors = 0;
    let recentSource: string | null = null;
    let recentSourceAt: string | null = null;
    for (const bucket of this.buckets.values()) {
      if (Date.parse(bucket.hourStart) >= since) {
        calls += bucket.calls;
        errors += bucket.errors;
        const entry = byKey.get(bucket.keyId) ?? { calls: 0, errors: 0 };
        entry.calls += bucket.calls;
        entry.errors += bucket.errors;
        byKey.set(bucket.keyId, entry);
      }
      // >= so that, within one millisecond, the later-recorded
      // bucket wins: it is the most recent call.
      if (!recentSourceAt || bucket.updatedAt >= recentSourceAt) {
        recentSource = bucket.lastSource;
        recentSourceAt = bucket.updatedAt;
      }
    }
    return { byKey, calls, errors, recentSource, recentSourceAt };
  }
}

function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, Buffer.from(JSON.stringify(value, null, 2), "utf8"));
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
