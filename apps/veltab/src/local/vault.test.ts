import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VaultEntryRecord } from "@veltab/gateway";
import { JsonVaultStore } from "./vault-store";
import { resolveVaultMasterKey } from "./vault-key";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "veltab-vault-"));
}

function record(id: string): VaultEntryRecord {
  return {
    id,
    site: "example.com",
    username: "alice",
    displayName: null,
    category: "general",
    agentPermission: "auto",
    profileIds: [],
    profileId: null,
    totpConfigured: false,
    sealedPayload: "vault:v1:AAAA.BBBB.CCCC.DDDD",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("JsonVaultStore", () => {
  test("CRUD persists across instances; file is 0600", async () => {
    const dir = tempDir();
    const store = new JsonVaultStore(dir);
    await store.add(record("vlt_1"));
    await store.add(record("vlt_2"));
    await store.update({ ...record("vlt_2"), site: "example.org" });
    await store.remove("vlt_1");

    const reopened = new JsonVaultStore(dir);
    const rows = await reopened.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.site).toBe("example.org");
    expect(await reopened.get("vlt_1")).toBeNull();

    const mode = statSync(join(dir, "vault.json")).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe("resolveVaultMasterKey", () => {
  const envKey = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");

  test("env key wins and is used verbatim", () => {
    const dir = tempDir();
    const key = resolveVaultMasterKey({ envValue: envKey, dataDir: dir });
    expect(key).not.toBeNull();
    expect(Buffer.from(key!).toString("base64")).toBe(envKey);
    // No key file is created when the env supplies the key.
    expect(existsSync(join(dir, "vault.key"))).toBe(false);
  });

  test("malformed env key fails closed (null), no file fallback", () => {
    const dir = tempDir();
    const key = resolveVaultMasterKey({ envValue: "bogus", dataDir: dir });
    expect(key).toBeNull();
    expect(existsSync(join(dir, "vault.key"))).toBe(false);
  });

  test("first start generates DATA_DIR/vault.key (0600); later starts reuse it", () => {
    const dir = tempDir();
    const first = resolveVaultMasterKey({ envValue: "", dataDir: dir });
    expect(first).not.toBeNull();
    expect(first!.length).toBe(32);
    const keyPath = join(dir, "vault.key");
    expect(existsSync(keyPath)).toBe(true);
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(keyPath, "utf8").trim()).toBe(Buffer.from(first!).toString("base64"));
    const second = resolveVaultMasterKey({ envValue: "", dataDir: dir });
    expect(Buffer.from(second!).equals(Buffer.from(first!))).toBe(true);
  });
});
