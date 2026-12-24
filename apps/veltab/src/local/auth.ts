/**
 * Local auth: admin + operator + viewer users in users.json
 * (scrypt password hashes), HMAC-signed session cookies, the
 * optional API key bearer, and login rate limiting. Ported from
 * the Go agent (internal/auth + httpapi identity) with the same
 * cookie/token shapes.
 */

import {
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync, openSync, readSync, writeSync, closeSync, renameSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ApiKeyStore } from "./api-keys";

const SESSION_TTL_MS = 7 * 24 * 60 * 60_000; // 7 days
const SCRYPT_KEYLEN = 32;

export type Role = "admin" | "operator" | "viewer";

export interface StoredUser {
  username: string;
  role: Role;
  /** scrypt hex: salt:hash */
  passwordHash: string;
}

interface UsersFile {
  users: StoredUser[];
}

/** A resolved caller: session user, bootstrap key, or managed key. */
export interface LocalIdentity {
  username: string;
  role: Role;
  /** Managed API key id, when the caller authenticated with one. */
  keyId?: string;
  /** Managed key browser scope (empty = every browser). */
  profileIds?: string[];
  /** True when authenticated with an API key (bootstrap or managed). */
  viaApiKey: boolean;
}

export class LocalAuth {
  private readonly usersPath: string;
  private users: StoredUser[] = [];
  private readonly hmacKey: Buffer;
  private readonly loginBuckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    dataDir: string,
    adminPassword: string,
    private readonly apiKey: string,
    private readonly apiKeys?: ApiKeyStore,
  ) {
    this.usersPath = join(dataDir, "users.json");
    mkdirSync(dataDir, { recursive: true });
    this.hmacKey = createHash("sha256")
      .update(`${adminPassword}:${apiKey}:${dataDir}`)
      .digest();
    this.load();
    const admin = this.users.find((user) => user.username === "admin");
    if (!admin) {
      this.users = [
        {
          username: "admin",
          role: "admin",
          passwordHash: hashPassword(adminPassword),
        },
        ...this.users,
      ];
      this.save();
    } else if (
      adminPassword !== "" &&
      !verifyPassword(admin.passwordHash, adminPassword)
    ) {
      // The environment is the operator's source of truth for
      // the single-admin local edition: a rotated ADMIN_PASSWORD
      // takes effect on this boot. Without this, the seeded
      // credential in users.json silently wins forever and the
      // operator believes the password changed when it has not.
      admin.passwordHash = hashPassword(adminPassword);
      this.save();
      console.log("veltab: admin password updated from ADMIN_PASSWORD");
    }
  }

  private load(): void {
    if (!existsSync(this.usersPath)) return;
    try {
      const file = JSON.parse(readAll(this.usersPath)) as UsersFile;
      this.users = file.users ?? [];
    } catch {
      this.users = [];
    }
  }

  private save(): void {
    const tmp = `${this.usersPath}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, Buffer.from(JSON.stringify({ users: this.users }), "utf8"));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.usersPath);
  }

  /** Session cookie value for a username. */
  sessionToken(username: string): string {
    const expires = Date.now() + SESSION_TTL_MS;
    const payload = `${username}:${expires}`;
    const sig = createHmac("sha256", this.hmacKey).update(payload).digest("base64url");
    return `${Buffer.from(payload).toString("base64url")}.${sig}`;
  }

  /** Resolve a session cookie value to a username, or null. */
  verifySession(token: string): string | null {
    const dot = token.indexOf(".");
    if (dot === -1) return null;
    const payloadB64 = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    let payload: string;
    try {
      payload = Buffer.from(payloadB64, "base64url").toString("utf8");
    } catch {
      return null;
    }
    const expected = createHmac("sha256", this.hmacKey).update(payload).digest("base64url");
    if (!safeEqual(sig, expected)) return null;
    const colon = payload.indexOf(":");
    if (colon === -1) return null;
    const username = payload.slice(0, colon);
    const expires = Number(payload.slice(colon + 1));
    if (!Number.isFinite(expires) || Date.now() > expires) return null;
    return username;
  }

  /** Login: verify the password, then mint the session token. */
  login(username: string, password: string): { token: string; role: Role } | null {
    this.rateLimitLogin(username);
    const user = this.users.find((candidate) => candidate.username === username);
    if (!user || !verifyPassword(user.passwordHash, password)) {
      throw new LoginError("wrong username or password");
    }
    return { token: this.sessionToken(user.username), role: user.role };
  }

  private rateLimitLogin(username: string): void {
    const key = `${username}:${clientBucket()}`;
    const now = Date.now();
    const bucket = this.loginBuckets.get(key);
    if (bucket && now < bucket.resetAt && bucket.count >= 10) {
      throw new LoginError("too many login attempts; try again later");
    }
    this.loginBuckets.set(key, {
      count: bucket && now < bucket.resetAt ? bucket.count + 1 : 1,
      resetAt: bucket && now < bucket.resetAt ? bucket.resetAt : now + 60_000,
    });
  }

  roleOf(username: string): Role {
    return this.users.find((user) => user.username === username)?.role ?? "viewer";
  }

  /**
   * Identity from a request: session cookie, then API key bearer.
   * The bearer is the bootstrap API_KEY first (unchanged behavior),
   * then any managed key from the ApiKeyStore.
   */
  identify(headers: Headers): LocalIdentity | null {

    const cookie = headers.get("cookie") ?? "";
    const match = /(?:^|;\s*)fp_session=([^;]+)/.exec(cookie);
    if (match) {
      const username = this.verifySession(match[1]!);
      if (username) return { username, role: this.roleOf(username), viaApiKey: false };
    }
    const authorization = headers.get("authorization") ?? "";
    if (authorization.startsWith("Bearer ")) {
      const candidate = authorization.slice(7).trim();
      if (this.apiKey && safeEqual(candidate, this.apiKey)) {
        return { username: "api-key", role: "admin", viaApiKey: true };
      }
      const managed = this.apiKeys?.resolve(candidate);
      if (managed) {
        return {
          username: `api-key:${managed.id}`,
          role: managed.role,
          keyId: managed.id,
          profileIds: managed.profileIds,
          viaApiKey: true,
        };
      }
    }
    return null;
  }
}

export class LoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginError";
  }
}

/** Rough per-process client bucket (source IP when available). */
function clientBucket(): string {
  return "local";
}

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

function verifyPassword(stored: string, password: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const hash = scryptSync(password, Buffer.from(saltHex, "hex"), SCRYPT_KEYLEN);
  return safeEqual(hash.toString("hex"), hashHex);
}

function safeEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

/** URL-safe random id (the Go agent's auth.RandomID). */
export function randomId(): string {
  return randomBytes(9).toString("base64url").replace(/[-_]/g, (c) => (c === "-" ? "a" : "b"));
}

/** URL-safe random token. */
export function randomToken(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

// (statSync reserved for future users.json hot reload)
void statSync;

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
