import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiKeyStore, sha256Hex } from "./api-keys";

function tempStore(): { store: ApiKeyStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "veltab-apikeys-"));
  return { store: new ApiKeyStore(dir), dir };
}

describe("ApiKeyStore", () => {
  test("create returns the plaintext once and stores only its hash", () => {
    const { store, dir } = tempStore();
    const { record, plaintext } = store.create({
      displayName: "CI",
      role: "operator",
      profileIds: [],
      expiresAt: null,
    });
    expect(plaintext.startsWith("vtb_")).toBe(true);
    expect(record.prefix).toBe(plaintext.slice(0, 12));
    expect(record.keyHash).toBe(sha256Hex(plaintext));
    // The persisted file must never contain the plaintext.
    const raw = readFileSync(join(dir, "api-keys.json"), "utf8");
    expect(raw).not.toContain(plaintext);
    expect(raw).toContain(record.keyHash);
    // A fresh store over the same dir resolves the key.
    const reopened = new ApiKeyStore(dir);
    expect(reopened.resolve(plaintext)?.id).toBe(record.id);
  });

  test("resolve rejects unknown, revoked, and expired keys", () => {
    const { store } = tempStore();
    const live = store.create({
      displayName: "live",
      role: "viewer",
      profileIds: [],
      expiresAt: null,
    });
    expect(store.resolve("vtb_unknown")).toBeNull();
    expect(store.resolve(live.plaintext)?.role).toBe("viewer");

    const revoked = store.create({
      displayName: "revoked",
      role: "admin",
      profileIds: [],
      expiresAt: null,
    });
    store.revoke(revoked.record.id);
    expect(store.resolve(revoked.plaintext)).toBeNull();
    expect(store.peek(revoked.plaintext)).toBeNull();

    const expired = store.create({
      displayName: "expired",
      role: "admin",
      profileIds: [],
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(store.resolve(expired.plaintext)).toBeNull();
  });

  test("lastUsedAt is maintained on resolve, throttled", () => {
    const { store } = tempStore();
    const { record, plaintext } = store.create({
      displayName: "used",
      role: "admin",
      profileIds: [],
      expiresAt: null,
    });
    expect(record.lastUsedAt).toBeNull();
    const first = store.resolve(plaintext);
    expect(first?.lastUsedAt).not.toBeNull();
    const stamp = first!.lastUsedAt;
    const second = store.resolve(plaintext);
    expect(second?.lastUsedAt).toBe(stamp);
  });

  test("usage aggregates per key over 24h with sources", () => {
    const { store, dir } = tempStore();
    const a = store.create({
      displayName: "a",
      role: "admin",
      profileIds: [],
      expiresAt: null,
    });
    const b = store.create({
      displayName: "b",
      role: "admin",
      profileIds: [],
      expiresAt: null,
    });
    store.recordUsage(a.record.id, "curl", false);
    store.recordUsage(a.record.id, "curl", true);
    store.recordUsage(b.record.id, "claude-mcp-agent", false);
    store.flushUsage();
    const usage = store.usage24h();
    expect(usage.calls).toBe(3);
    expect(usage.errors).toBe(1);
    expect(usage.byKey.get(a.record.id)).toEqual({ calls: 2, errors: 1 });
    expect(usage.recentSource).toBe("claude-mcp-agent");
    // Usage persists across restarts.
    const reopened = new ApiKeyStore(dir);
    expect(reopened.usage24h().calls).toBe(3);
    // The usage file holds counters only, never key material.
    const raw = readFileSync(join(dir, "api-key-usage.json"), "utf8");
    expect(raw).not.toContain(a.plaintext);
  });
});
