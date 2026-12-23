import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonProxyStore, ProxyUriCodec } from "./proxy-store";
import type { ProxyRecord } from "@veltab/gateway";

const PASSWORD = "p4ssw0rd-xyz";
const URI = `socks5://alice:${PASSWORD}@proxy.example.com:1080`;

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "veltab-proxy-store-"));
}

function record(id: string, encryptedUri: string): ProxyRecord {
  return {
    id,
    displayName: "US residential",
    protocol: "socks5",
    host: "proxy.example.com",
    port: 1080,
    region: null,
    note: "",
    encryptedUri,
    status: "unknown",
    latencyMs: null,
    lastCheckedAt: null,
    lastError: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
  };
}

describe("ProxyUriCodec", () => {
  test("round-trips and uses the cloud envelope format", async () => {
    const codec = new ProxyUriCodec(tempDir());
    const encrypted = await codec.encryptUri(URI);
    expect(encrypted.startsWith("enc:v2:")).toBe(true);
    expect(encrypted).not.toContain(PASSWORD);
    expect(encrypted).not.toContain("socks5://");
    expect(await codec.decryptUri(encrypted)).toBe(URI);
  });

  test("the key file persists across instances; a foreign key cannot decrypt", async () => {
    const dir = tempDir();
    const codec = new ProxyUriCodec(dir);
    const encrypted = await codec.encryptUri(URI);
    const reopened = new ProxyUriCodec(dir);
    expect(await reopened.decryptUri(encrypted)).toBe(URI);

    const foreign = new ProxyUriCodec(tempDir());
    expect(await foreign.decryptUri(encrypted)).toBeNull();
  });

  test("tampered ciphertext and malformed values decrypt to null; plaintext passes through", async () => {
    const codec = new ProxyUriCodec(tempDir());
    const encrypted = await codec.encryptUri(URI);
    const tampered = `${encrypted.slice(0, -4)}AAAA`;
    expect(await codec.decryptUri(tampered)).toBeNull();
    expect(await codec.decryptUri("enc:v2:not-a-payload")).toBeNull();
    expect(await codec.decryptUri("socks5://plain.example.com:1080")).toBe(
      "socks5://plain.example.com:1080",
    );
    expect(await codec.decryptUri("")).toBeNull();
  });

  test("the key file is owner-only", () => {
    const dir = tempDir();
    new ProxyUriCodec(dir);
    const mode = statSync(join(dir, "proxy-encryption.key")).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe("JsonProxyStore", () => {
  test("CRUD persists across instances and the file holds no plaintext credentials", async () => {
    const dir = tempDir();
    const codec = new ProxyUriCodec(dir);
    const store = new JsonProxyStore(dir);
    await store.add(record("prx_1", await codec.encryptUri(URI)));
    expect((await store.get("prx_1"))?.displayName).toBe("US residential");

    const onDisk = readFileSync(join(dir, "proxies.json"), "utf8");
    expect(onDisk).not.toContain(PASSWORD);
    expect(onDisk).not.toContain("alice");
    expect(onDisk).not.toContain("socks5://");

    const reopened = new JsonProxyStore(dir);
    expect((await reopened.list()).map((row) => row.id)).toEqual(["prx_1"]);
    await reopened.update({
      ...(await reopened.get("prx_1"))!,
      status: "ok",
      latencyMs: 42,
    });
    expect((await reopened.get("prx_1"))?.status).toBe("ok");
    await reopened.remove("prx_1");
    expect(await reopened.get("prx_1")).toBeNull();
    expect(await new JsonProxyStore(dir).list()).toEqual([]);
  });
});
