import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { DefaultBrowserService } from "@veltab/browser";
import type { Clock, GeoProbe, ProfileRepo } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import {
  ApiError,
  VaultService,
  errorBodyOf,
  mcpRoutes,
  parseVaultMasterKey,
  totpAt,
  vaultRoutes,
  type VaultCaller,
  type VaultEntryRecord,
  type VaultStore,
} from "../src/index";

class MemVaultStore implements VaultStore {
  readonly records = new Map<string, VaultEntryRecord>();
  async list() {
    return [...this.records.values()];
  }
  async get(id: string) {
    return this.records.get(id) ?? null;
  }
  async add(record: VaultEntryRecord) {
    this.records.set(record.id, record);
  }
  async update(record: VaultEntryRecord) {
    this.records.set(record.id, record);
  }
  async remove(id: string) {
    this.records.delete(id);
  }
}

const MASTER_KEY_B64 = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const SECRET_PASSWORD = "s3cret-passphrase";
const TOTP_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const admin: VaultCaller = { actor: "admin", canOperate: true, viaApiKey: false };
const agent: VaultCaller = { actor: "api-key", canOperate: true, viaApiKey: true };
const viewer: VaultCaller = { actor: "viewer", canOperate: false, viaApiKey: false };

function makeVault(masterKey: Uint8Array | null = parseVaultMasterKey(MASTER_KEY_B64)) {
  const store = new MemVaultStore();
  const auditRows: { actor: string; action: string; detail?: string | null }[] = [];
  const profiles = new Set<string>(["prof_1", "prof_2"]);
  const service = new VaultService({
    store,
    masterKey: () => masterKey,
    profileExists: async (id) => profiles.has(id),
    audit: {
      async record(entry) {
        auditRows.push(entry);
      },
    },
  });
  return { store, auditRows, service };
}

describe("vault crypto + totp primitives", () => {
  test("parseVaultMasterKey accepts exactly 32 bytes", () => {
    expect(parseVaultMasterKey(MASTER_KEY_B64)?.length).toBe(32);
    expect(parseVaultMasterKey(undefined)).toBeNull();
    expect(parseVaultMasterKey("")).toBeNull();
    expect(parseVaultMasterKey("not base64!!")).toBeNull();
    expect(parseVaultMasterKey(Buffer.from("short").toString("base64"))).toBeNull();
  });

  test("totpAt matches the RFC 6238 test vector", async () => {
    // Secret is base32 of ASCII "12345678901234567890"; at t=59s
    // the SHA-1 code is 287082.
    const result = await totpAt(TOTP_SECRET, 59_000);
    expect(result.code).toBe("287082");
    expect(result.period).toBe(30);
    expect(result.remainingSeconds).toBe(1);
  });
});

describe("VaultService", () => {
  test("CRUD round trip; list/get never expose the password", async () => {
    const { service } = makeVault();
    const created = await service.create(admin, {
      site: "example.com",
      username: "alice",
      displayName: "Alice main",
      category: "social",
      password: SECRET_PASSWORD,
      note: "recovery codes in drawer",
      profileIds: ["prof_1"],
    });
    expect(created.name).toBe(`vaultEntries/${created.id}`);
    expect(created.profileId).toBe("prof_1");
    expect(created).not.toHaveProperty("password");

    const listed = await service.list({});
    expect(listed.vaultEntries).toHaveLength(1);
    expect(listed.entries).toHaveLength(1);
    expect(listed.vaultEntries[0]).not.toHaveProperty("password");

    const fetched = await service.get(created.id);
    expect(fetched.note).toBe("recovery codes in drawer");
    expect(fetched).not.toHaveProperty("password");

    const searched = await service.list({ q: "ALICE" });
    expect(searched.vaultEntries).toHaveLength(1);
    const byProfile = await service.list({ profileId: "prof_1" });
    expect(byProfile.vaultEntries).toHaveLength(1);
    const wrongProfile = await service.list({ profileId: "prof_2" });
    expect(wrongProfile.vaultEntries).toHaveLength(0);

    // Partial update: note changes, password survives.
    const updated = await service.update(admin, created.id, { note: "new note" });
    expect(updated.updateTime >= created.updateTime).toBe(true);
    const fetchedAfter = await service.get(created.id);
    expect(fetchedAfter.note).toBe("new note");
    const revealed = await service.reveal(admin, created.id);
    expect(revealed.password).toBe(SECRET_PASSWORD);

    await service.remove(admin, created.id);
    expect((await service.list({})).vaultEntries).toHaveLength(0);
    await expect(service.get(created.id)).rejects.toMatchObject({
      status: "NOT_FOUND",
    });
  });

  test("ciphertext at rest contains no plaintext secrets", async () => {
    const { service, store } = makeVault();
    const created = await service.create(admin, {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
      note: "a very secret note",
      totpSecret: TOTP_SECRET,
    });
    const record = store.records.get(created.id)!;
    expect(record.sealedPayload.startsWith("vault:v1:")).toBe(true);
    const atRest = JSON.stringify(record);
    expect(atRest).not.toContain(SECRET_PASSWORD);
    expect(atRest).not.toContain("a very secret note");
    expect(atRest).not.toContain(TOTP_SECRET);
    expect(record.totpConfigured).toBe(true);
  });

  test("reveal writes an audit row; create/update/delete audited too", async () => {
    const { service, auditRows } = makeVault();
    const created = await service.create(admin, {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
    });
    await service.reveal(admin, created.id);
    await service.update(admin, created.id, { site: "example.org" });
    await service.remove(admin, created.id);
    const actions = auditRows.map((row) => row.action);
    expect(actions).toEqual(["vault_create", "vault_reveal", "vault_update", "vault_delete"]);
    for (const row of auditRows) {
      expect(row.detail ?? "").not.toContain(SECRET_PASSWORD);
      expect(JSON.parse(row.detail!).entryId).toBe(created.id);
    }
  });

  test("totp returns a live code and audits vault_totp", async () => {
    const { service, auditRows } = makeVault();
    const created = await service.create(admin, {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
      totpSecret: TOTP_SECRET,
    });
    const result = await service.totp(admin, created.id);
    expect(result.code).toMatch(/^\d{6}$/);
    expect(result.code).toBe((await totpAt(TOTP_SECRET)).code);
    expect(auditRows.map((row) => row.action)).toContain("vault_totp");

    const noTotp = await service.create(admin, {
      site: "example.net",
      username: "bob",
      password: SECRET_PASSWORD,
    });
    await expect(service.totp(admin, noTotp.id)).rejects.toMatchObject({
      status: "FAILED_PRECONDITION",
      reason: "TOTP_NOT_CONFIGURED",
    });
  });

  test("viewer cannot create, reveal, update or delete", async () => {
    const { service } = makeVault();
    await expect(
      service.create(viewer, {
        site: "example.com",
        username: "alice",
        password: SECRET_PASSWORD,
      }),
    ).rejects.toMatchObject({ status: "PERMISSION_DENIED", reason: "VIEWER_READ_ONLY" });
    const created = await service.create(admin, {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
    });
    await expect(service.reveal(viewer, created.id)).rejects.toMatchObject({
      status: "PERMISSION_DENIED",
    });
    await expect(service.update(viewer, created.id, { note: "x" })).rejects.toMatchObject({
      status: "PERMISSION_DENIED",
    });
    await expect(service.remove(viewer, created.id)).rejects.toMatchObject({
      status: "PERMISSION_DENIED",
    });
    // Viewers may still read metadata.
    expect((await service.list({})).vaultEntries).toHaveLength(1);
  });

  test("ask entries refuse agent callers on reveal and totp, audited as denied", async () => {
    const { service, auditRows } = makeVault();
    const ask = await service.create(admin, {
      site: "bank.example",
      username: "alice",
      password: SECRET_PASSWORD,
      totpSecret: TOTP_SECRET,
      agentPermission: "ask",
    });
    await expect(service.reveal(agent, ask.id)).rejects.toMatchObject({
      status: "PERMISSION_DENIED",
      reason: "VAULT_APPROVAL_REQUIRED",
    });
    await expect(service.totp(agent, ask.id)).rejects.toMatchObject({
      reason: "VAULT_APPROVAL_REQUIRED",
    });
    const denied = auditRows.filter((row) => row.action.endsWith("_denied"));
    expect(denied.map((row) => row.action)).toEqual(["vault_reveal_denied", "vault_totp_denied"]);
    // The owner in their own session is unaffected.
    expect((await service.reveal(admin, ask.id)).password).toBe(SECRET_PASSWORD);
    // Auto entries reveal for agents.
    const auto = await service.create(admin, {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
    });
    expect((await service.reveal(agent, auto.id)).password).toBe(SECRET_PASSWORD);
  });

  test("missing master key makes everything UNAVAILABLE, never plaintext", async () => {
    const { service } = makeVault(null);
    await expect(
      service.create(admin, {
        site: "example.com",
        username: "alice",
        password: SECRET_PASSWORD,
      }),
    ).rejects.toMatchObject({ status: "UNAVAILABLE", reason: "VAULT_NOT_CONFIGURED" });
    await expect(service.list({})).rejects.toMatchObject({
      reason: "VAULT_NOT_CONFIGURED",
    });
  });

  test("validation: bad category, unknown profile, oversized site", async () => {
    const { service } = makeVault();
    await expect(
      service.create(admin, {
        site: "example.com",
        username: "alice",
        password: SECRET_PASSWORD,
        category: "games",
      }),
    ).rejects.toMatchObject({ status: "INVALID_ARGUMENT" });
    await expect(
      service.create(admin, {
        site: "example.com",
        username: "alice",
        password: SECRET_PASSWORD,
        profileIds: ["prof_missing"],
      }),
    ).rejects.toMatchObject({ status: "INVALID_ARGUMENT" });
    await expect(
      service.create(admin, {
        site: "x".repeat(201),
        username: "alice",
        password: SECRET_PASSWORD,
      }),
    ).rejects.toMatchObject({ status: "INVALID_ARGUMENT" });
  });

  test("wrong master key surfaces a decrypt error, not plaintext", async () => {
    const { service, store } = makeVault();
    const created = await service.create(admin, {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
    });
    const other = new VaultService({
      store,
      masterKey: () =>
        parseVaultMasterKey(Buffer.from("abcdef0123456789abcdef0123456789").toString("base64")),
      profileExists: async () => true,
    });
    await expect(other.reveal(admin, created.id)).rejects.toMatchObject({
      status: "INTERNAL",
    });
  });
});

describe("vault HTTP routes", () => {
  function makeApp() {
    const { service, auditRows } = makeVault();
    const identify = async (request: Request) => {
      const role = request.headers.get("x-role");
      if (!role) throw new ApiError("UNAUTHENTICATED", "unauthenticated");
      return {
        role,
        actor: role === "apikey" ? "api-key" : role,
        canOperate: role !== "viewer",
        viaApiKey: role === "apikey",
      };
    };
    const app = new Hono();
    app.onError((error, context) => {
      const body = errorBodyOf(error);
      return context.json({ error: body }, body.code as 500);
    });
    app.route("/", vaultRoutes({ vault: service, identify }));
    const call = async (
      method: string,
      path: string,
      role: string | null = "admin",
      body?: unknown,
    ) => {
      const response = await app.fetch(
        new Request(`http://local${path}`, {
          method,
          headers: {
            ...(role ? { "x-role": role } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
      );
      return { status: response.status, body: (await response.json()) as any };
    };
    return { call, auditRows };
  }

  test("CRUD + reveal over HTTP with the cloud wire shape", async () => {
    const { call } = makeApp();
    const created = await call("POST", "/v1/vaultEntries", "admin", {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
      profileIds: ["prof_1"],
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    const list = await call("GET", "/v1/vaultEntries?profile_id=prof_1");
    expect(list.status).toBe(200);
    expect(list.body.vaultEntries).toHaveLength(1);
    expect(list.body.entries).toHaveLength(1);

    const revealed = await call("POST", `/v1/vaultEntries/${id}:reveal`);
    expect(revealed.status).toBe(200);
    expect(revealed.body.password).toBe(SECRET_PASSWORD);

    const removed = await call("DELETE", `/v1/vaultEntries/${id}`);
    expect(removed.status).toBe(200);
    const after = await call("GET", `/v1/vaultEntries/${id}`);
    expect(after.status).toBe(404);
  });

  test("unauthenticated and viewer callers are refused", async () => {
    const { call } = makeApp();
    const anon = await call("GET", "/v1/vaultEntries", null);
    expect(anon.status).toBe(401);
    const viewerCreate = await call("POST", "/v1/vaultEntries", "viewer", {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
    });
    expect(viewerCreate.status).toBe(403);
    expect(viewerCreate.body.error.details[0].reason).toBe("VIEWER_READ_ONLY");
  });

  test("API-key caller is refused reveal of an ask entry over HTTP", async () => {
    const { call, auditRows } = makeApp();
    const created = await call("POST", "/v1/vaultEntries", "admin", {
      site: "bank.example",
      username: "alice",
      password: SECRET_PASSWORD,
      agentPermission: "ask",
    });
    const id = created.body.id as string;
    const denied = await call("POST", `/v1/vaultEntries/${id}:reveal`, "apikey");
    expect(denied.status).toBe(403);
    expect(denied.body.error.details[0].reason).toBe("VAULT_APPROVAL_REQUIRED");
    expect(auditRows.map((row) => row.action)).toContain("vault_reveal_denied");
  });
});

class MemRepo implements ProfileRepo {
  readonly records = new Map<string, import("@veltab/browser").ProfileRecord>();
  async add(profile: import("@veltab/browser").ProfileRecord) {
    this.records.set(profile.id, profile);
  }
  async get(id: string) {
    return this.records.get(id) ?? null;
  }
  async list() {
    return [...this.records.values()];
  }
  async update(profile: import("@veltab/browser").ProfileRecord) {
    this.records.set(profile.id, profile);
  }
  async remove(id: string) {
    this.records.delete(id);
  }
  async byName(name: string) {
    return [...this.records.values()].find((r) => r.displayName === name) ?? null;
  }
}

const fakeGeo: GeoProbe = {
  async detect() {
    return { ip: "203.0.113.9" };
  },
  async assertProxyAllowed() {},
};

function makeClock(): Clock {
  let n = 0;
  return {
    now: () => Date.now(),
    iso: () => new Date().toISOString(),
    randomId: () => `id${++n}`,
    randomToken: (bytes: number) => "t".repeat(bytes),
  };
}

describe("vault MCP tools", () => {
  test("list + reveal run the real service; ask entries refuse MCP", async () => {
    const { service } = makeVault();
    const auto = await service.create(admin, {
      site: "example.com",
      username: "alice",
      password: SECRET_PASSWORD,
    });
    const ask = await service.create(admin, {
      site: "bank.example",
      username: "alice",
      password: SECRET_PASSWORD,
      agentPermission: "ask",
    });
    const host = createFakeHost();
    const browserService = new DefaultBrowserService({
      host,
      repo: new MemRepo(),
      geo: fakeGeo,
      audit: {
        async record() {},
        async recent() {
          return [];
        },
      },
      clock: makeClock(),
      defaultEngine: "chromium",
      defaultIdleStopMinutes: 30,
    });
    const app = new Hono();
    app.route(
      "/",
      mcpRoutes({
        service: browserService,
        host,
        baseUrl: "https://veltab.local",
        identify: async () => ({ role: "admin", actor: "api-key", canOperate: true }),
        takeoverUrl: async (record, mode) =>
          `https://veltab.local/takeover/${record.id}?mode=${mode}`,
        vault: {
          listEntries: async (caller, q) =>
            (await service.list({ q })).entries.map((entry) => ({
              id: entry.id,
              site: entry.site,
              username: entry.username,
              agentPermission: entry.agentPermission,
            })),
          revealPassword: async (caller, entryId) =>
            (await service.reveal(caller, entryId)).password,
        },
      }),
    );
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const response = await app.fetch(
        new Request("http://local/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      return (await response.json()) as any;
    };

    const listed = await callTool("veltab_list_vault_entries", {});
    const listedText = listed.result.content[0].text as string;
    expect(listedText).toContain("example.com");
    expect(listedText).not.toContain(SECRET_PASSWORD);

    const revealed = await callTool("veltab_reveal_vault_entry", { id: auto.id });
    expect(revealed.result.content[0].text).toContain(SECRET_PASSWORD);

    const denied = await callTool("veltab_reveal_vault_entry", { id: ask.id });
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0].text).toContain("ask first");
  });
});
