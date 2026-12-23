import { describe, expect, test } from "bun:test";
import type { BrowserGatewayInput, GatewayIdentity } from "../src/index";
import { createBrowserGateway } from "../src/index";
import type { ProxyRecord, ProxyStore } from "../src/proxies";
import { DefaultBrowserService } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import type { AuditLog, Clock, GeoProbe, ProfileRecord, ProfileRepo } from "@veltab/browser";

// ----------------------------------------------------------------
// Test ports

class MemRepo implements ProfileRepo {
  readonly records = new Map<string, ProfileRecord>();
  async add(profile: ProfileRecord) {
    this.records.set(profile.id, profile);
  }
  async get(id: string) {
    return this.records.get(id) ?? null;
  }
  async list() {
    return [...this.records.values()];
  }
  async update(profile: ProfileRecord) {
    this.records.set(profile.id, profile);
  }
  async remove(id: string) {
    this.records.delete(id);
  }
  async byName(name: string) {
    return [...this.records.values()].find((r) => r.displayName === name) ?? null;
  }
}

class MemProxyStore implements ProxyStore {
  readonly records = new Map<string, ProxyRecord>();
  async list() {
    return [...this.records.values()];
  }
  async get(id: string) {
    return this.records.get(id) ?? null;
  }
  async add(record: ProxyRecord) {
    this.records.set(record.id, record);
  }
  async update(record: ProxyRecord) {
    this.records.set(record.id, record);
  }
  async remove(id: string) {
    this.records.delete(id);
  }
}

const fakeGeo: GeoProbe = {
  async detect() {
    return { ip: "203.0.113.9", timezone: "Europe/Paris", language: "fr-FR" };
  },
  async assertProxyAllowed() {},
};

function makeClock(): Clock {
  let n = 0;
  return {
    now: () => Date.now(),
    iso: () => new Date().toISOString(),
    randomId: () => `id${++n}${Math.random().toString(36).slice(2, 8)}`,
    randomToken: (bytes: number) => "t".repeat(bytes),
  };
}

/** Reversible test codec: ciphertext is opaque (no plaintext substrings). */
const codec = {
  async encryptUri(plain: string): Promise<string> {
    return `enc:test:${Buffer.from(plain, "utf8").toString("base64")}`;
  },
  async decryptUri(stored: string): Promise<string | null> {
    if (!stored.startsWith("enc:test:")) return null;
    return Buffer.from(stored.slice("enc:test:".length), "base64").toString("utf8");
  },
};

const PASSWORD = "p4ssw0rd-xyz";

function makeGateway(options?: { viewer?: boolean; withPolicy?: boolean }) {
  const host = createFakeHost();
  const repo = new MemRepo();
  const service = new DefaultBrowserService({
    host,
    repo,
    geo: fakeGeo,
    audit: {
      async record() {},
      async recent() {
        return [];
      },
    } satisfies AuditLog,
    clock: makeClock(),
    defaultEngine: "chromium",
    defaultIdleStopMinutes: 30,
  });
  const proxyStore = new MemProxyStore();
  const audits: { actor: string; action: string; detail?: string | null }[] = [];
  const identity: GatewayIdentity = options?.viewer
    ? { role: "viewer", actor: "viewer", canOperate: false }
    : { role: "admin", actor: "admin", canOperate: true };
  const input: BrowserGatewayInput = {
    service,
    identify: async () => identity,
    toResource: (record, status) => ({
      id: record.id,
      displayName: record.displayName,
      fingerprintSeed: record.seed,
      timezone: record.timezone,
      language: record.language,
      proxyUri: record.proxyUri ? record.proxyUri.replace(/\/\/[^@]*@/, "//***@") : null,
      proxyId: record.proxyId ?? null,
      tags: record.tags,
      platform: record.platform,
      cameraPassthrough: record.cameraPassthrough,
      engine: record.engine === "" ? "chromium" : record.engine,
      state: status?.running ? "running" : "stopped",
      controller: status?.lease.controller ?? "idle",
      createTime: record.createdAt,
    }),
    takeoverUrl: async (record, _identity, mode) => ({
      url: `/takeover/${record.id}?mode=${mode}`,
      mode,
    }),
    screenshot: async () => null,
    selfcheck: async () => [],
    proxyCheck: async () => ({ ok: true }),
    platformDefaultEngine: async () => "chromium",
    proxies: {
      store: proxyStore,
      encryptUri: codec.encryptUri,
      decryptUri: codec.decryptUri,
      detect: async (uri: string) => {
        if (uri.includes("bad")) throw new Error("connect timeout");
        return {
          ip: "203.0.113.9",
          country: "United States",
          city: "Los Angeles",
          timezone: "America/Los_Angeles",
          lang: "en-US",
        };
      },
      ...(options?.withPolicy
        ? {}
        : {
            assertProxyAllowed: async (uri: string) => {
              const host = new URL(uri).hostname;
              if (host === "10.0.0.1" || host === "localhost") {
                throw new Error(`private proxy host ${host} is not allowed`);
              }
            },
          }),
      recordAudit: async (actor, action, detail) => {
        audits.push({ actor, action, detail });
      },
    },
  };
  const app = createBrowserGateway(input);
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.fetch(
      new Request(`http://local${path}`, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
      text,
    };
  };
  return { app, call, service, repo, proxyStore, audits };
}

async function createProxy(
  call: ReturnType<typeof makeGateway>["call"],
  overrides?: Record<string, unknown>,
) {
  const res = await call("POST", "/v1/proxies", {
    displayName: "US residential",
    protocol: "socks5",
    host: "proxy.example.com",
    port: 1080,
    username: "alice",
    password: PASSWORD,
    ...overrides,
  });
  expect(res.status).toBe(201);
  return res.body;
}

async function createProfile(
  call: ReturnType<typeof makeGateway>["call"],
  overrides?: Record<string, unknown>,
) {
  const res = await call("POST", "/v1/profiles", {
    displayName: `browser-${Math.random().toString(36).slice(2, 8)}`,
    timezone: "UTC",
    language: "en-US",
    ...overrides,
  });
  expect(res.status).toBe(201);
  return res.body["profile"] as Record<string, unknown>;
}

// ----------------------------------------------------------------
// CRUD + credential hygiene

describe("proxy library CRUD", () => {
  test("create returns the cloud-shaped resource and never the password", async () => {
    const { call, proxyStore } = makeGateway();
    const body = await createProxy(call);
    expect(body["name"]).toBe(`proxies/${body["id"]}`);
    expect(body["displayName"]).toBe("US residential");
    expect(body["protocol"]).toBe("socks5");
    expect(body["address"]).toBe("proxy.example.com:1080");
    expect(body["hasAuth"]).toBe(true);
    expect(body["status"]).toBe("unknown");
    expect(body["latencyMs"]).toBeNull();
    expect(body["profiles"]).toEqual([]);
    // No credential material anywhere in the response.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain("alice");
    expect(body["password"]).toBeUndefined();
    expect(body["username"]).toBeUndefined();
    // At rest the URI is ciphertext, not the plaintext URI.
    const stored = await proxyStore.get(body["id"] as string);
    expect(stored?.encryptedUri.startsWith("enc:test:")).toBe(true);
    expect(stored?.encryptedUri).not.toContain(PASSWORD);
    expect(stored?.encryptedUri).not.toContain("socks5://");
  });

  test("list returns entries with hasAuth and bound profiles, no secrets", async () => {
    const { call } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call);
    await call("POST", `/v1/proxies/${proxy["id"]}:bind`, {
      profileId: profile["id"],
    });
    const res = await call("GET", "/v1/proxies");
    expect(res.status).toBe(200);
    const rows = res.body["proxies"] as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["hasAuth"]).toBe(true);
    const bound = rows[0]?.["profiles"] as Record<string, unknown>[];
    expect(bound).toHaveLength(1);
    expect(bound[0]?.["id"]).toBe(profile["id"]);
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);
  });

  test("validation: bad protocol, private host, socks4 auth, bad port", async () => {
    const { call } = makeGateway();
    const badProtocol = await call("POST", "/v1/proxies", {
      displayName: "x",
      protocol: "gopher",
      host: "proxy.example.com",
      port: 1080,
    });
    expect(badProtocol.status).toBe(400);
    expect((badProtocol.body["error"] as Record<string, unknown>)["status"]).toBe(
      "INVALID_ARGUMENT",
    );

    const privateHost = await call("POST", "/v1/proxies", {
      displayName: "x",
      protocol: "socks5",
      host: "10.0.0.1",
      port: 1080,
    });
    expect(privateHost.status).toBe(400);

    const socks4Auth = await call("POST", "/v1/proxies", {
      displayName: "x",
      protocol: "socks4",
      host: "proxy.example.com",
      port: 1080,
      username: "alice",
    });
    expect(socks4Auth.status).toBe(400);

    const badPort = await call("POST", "/v1/proxies", {
      displayName: "x",
      protocol: "socks5",
      host: "proxy.example.com",
      port: 70000,
    });
    expect(badPort.status).toBe(400);
  });

  test("without an injected policy, literal private hosts are rejected", async () => {
    const { call } = makeGateway({ withPolicy: true });
    const res = await call("POST", "/v1/proxies", {
      displayName: "x",
      protocol: "socks5",
      host: "192.168.1.10",
      port: 1080,
    });
    expect(res.status).toBe(400);
  });

  test("patch renames without resetting status; connection change resets and propagates", async () => {
    const { call, service } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call);
    await call("POST", `/v1/proxies/${proxy["id"]}:bind`, {
      profileId: profile["id"],
    });
    await call("POST", `/v1/proxies/${proxy["id"]}:test`, {});

    const renamed = await call("PATCH", `/v1/proxies/${proxy["id"]}`, {
      displayName: "Renamed",
      note: "line A",
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body["displayName"]).toBe("Renamed");
    expect(renamed.body["status"]).toBe("ok");

    const moved = await call("PATCH", `/v1/proxies/${proxy["id"]}`, {
      host: "other.example.com",
      port: 2080,
    });
    expect(moved.status).toBe(200);
    expect(moved.body["status"]).toBe("unknown");
    expect(moved.body["latencyMs"]).toBeNull();
    expect(moved.body["address"]).toBe("other.example.com:2080");
    // The bound profile took the new URI through the update channel.
    const record = await service.get(profile["id"] as string);
    expect(record?.proxyUri).toBe(`socks5://alice:${PASSWORD}@other.example.com:2080`);
    expect(record?.proxyId).toBe(proxy["id"]);
  });

  test("patch with empty credentials clears auth", async () => {
    const { call } = makeGateway();
    const proxy = await createProxy(call);
    const cleared = await call("PATCH", `/v1/proxies/${proxy["id"]}`, {
      username: "",
      password: "",
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body["hasAuth"]).toBe(false);
  });

  test("delete unbinds bound profiles and removes the entry", async () => {
    const { call, service } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call);
    await call("POST", `/v1/proxies/${proxy["id"]}:bind`, {
      profileId: profile["id"],
    });
    const res = await call("DELETE", `/v1/proxies/${proxy["id"]}`);
    expect(res.status).toBe(200);
    const record = await service.get(profile["id"] as string);
    expect(record?.proxyUri).toBeNull();
    expect(record?.proxyId).toBeNull();
    const list = await call("GET", "/v1/proxies");
    expect(list.body["proxies"]).toEqual([]);
    const again = await call("DELETE", `/v1/proxies/${proxy["id"]}`);
    expect(again.status).toBe(404);
  });

  test("audit actions are recorded", async () => {
    const { call, audits } = makeGateway();
    const proxy = await createProxy(call);
    await call("POST", `/v1/proxies/${proxy["id"]}:test`, {});
    expect(audits.map((row) => row.action)).toEqual(["proxy_create", "proxy_test"]);
  });

  test("viewer can read but cannot mutate", async () => {
    const { call } = makeGateway({ viewer: true });
    const list = await call("GET", "/v1/proxies");
    expect(list.status).toBe(200);
    const create = await call("POST", "/v1/proxies", {
      displayName: "x",
      protocol: "socks5",
      host: "proxy.example.com",
      port: 1080,
    });
    expect(create.status).toBe(403);
  });
});

// ----------------------------------------------------------------
// Connectivity tests (mocked exit detection)

describe("proxy library tests", () => {
  test("single test records ok status, latency and detected region", async () => {
    const { call } = makeGateway();
    const proxy = await createProxy(call);
    const res = await call("POST", `/v1/proxies/${proxy["id"]}:test`, {});
    expect(res.status).toBe(200);
    expect(res.body["status"]).toBe("ok");
    expect(typeof res.body["latencyMs"]).toBe("number");
    expect(res.body["region"]).toBe("United States · Los Angeles");
    expect(res.body["lastCheckedAt"]).not.toBeNull();
    expect(res.body["lastError"]).toBeNull();
  });

  test("single test records failure with the probe error", async () => {
    const { call } = makeGateway();
    const proxy = await createProxy(call, { host: "bad.example.com" });
    const res = await call("POST", `/v1/proxies/${proxy["id"]}:test`, {});
    expect(res.status).toBe(200);
    expect(res.body["status"]).toBe("failed");
    expect(res.body["lastError"]).toContain("connect timeout");
  });

  test("batch test covers all entries or the requested ids", async () => {
    const { call } = makeGateway();
    const a = await createProxy(call, { displayName: "A" });
    await createProxy(call, { displayName: "B", host: "bad.example.com" });
    const all = await call("POST", "/v1/proxies:batchTest", {});
    expect(all.status).toBe(200);
    const results = all.body["results"] as Record<string, unknown>[];
    expect(results).toHaveLength(2);
    expect(results.map((row) => row["status"]).sort()).toEqual(["failed", "ok"]);
    const one = await call("POST", "/v1/proxies:batchTest", {
      ids: [a["id"]],
    });
    expect(one.body["results"]).toHaveLength(1);
  });
});

// ----------------------------------------------------------------
// Binding

describe("proxy binding", () => {
  test("bind sets proxyId + resolved URI; unbind clears both", async () => {
    const { call, service } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call);
    const bound = await call("POST", `/v1/proxies/${proxy["id"]}:bind`, {
      profileId: profile["id"],
    });
    expect(bound.status).toBe(200);
    const record = await service.get(profile["id"] as string);
    expect(record?.proxyId).toBe(proxy["id"]);
    expect(record?.proxyUri).toBe(`socks5://alice:${PASSWORD}@proxy.example.com:1080`);
    // The wire resource exposes the binding but only the masked URI.
    const got = await call("GET", `/v1/profiles/${profile["id"]}`);
    const wire = got.body["profile"] as Record<string, unknown>;
    expect(wire["proxyId"]).toBe(proxy["id"]);
    expect(wire["proxyUri"]).not.toContain(PASSWORD);

    const unbound = await call("POST", `/v1/proxies/${proxy["id"]}:unbind`, {
      profileId: profile["id"],
    });
    expect(unbound.status).toBe(200);
    const cleared = await service.get(profile["id"] as string);
    expect(cleared?.proxyId).toBeNull();
    expect(cleared?.proxyUri).toBeNull();
  });

  test("unbind of a non-bound pair is FAILED_PRECONDITION/PROXY_NOT_BOUND", async () => {
    const { call } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call);
    const res = await call("POST", `/v1/proxies/${proxy["id"]}:unbind`, {
      profileId: profile["id"],
    });
    expect(res.status).toBe(412); // FAILED_PRECONDITION
    const error = res.body["error"] as Record<string, unknown>;
    expect(error["status"]).toBe("FAILED_PRECONDITION");
    const details = error["details"] as Record<string, unknown>[];
    expect(details[0]?.["reason"]).toBe("PROXY_NOT_BOUND");
  });

  test("profile create with proxyId binds at creation; unknown id rejected", async () => {
    const { call, service } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call, { proxyId: proxy["id"] });
    const record = await service.get(profile["id"] as string);
    expect(record?.proxyId).toBe(proxy["id"]);
    expect(record?.proxyUri).toContain("proxy.example.com:1080");

    const bad = await call("POST", "/v1/profiles", {
      displayName: "nope",
      timezone: "UTC",
      language: "en-US",
      proxyId: "prx_missing",
    });
    expect(bad.status).toBe(400);
    const details = (bad.body["error"] as Record<string, unknown>)["details"] as Record<
      string,
      unknown
    >[];
    expect(details[0]?.["reason"]).toBe("PROXY_NOT_FOUND");
  });

  test("profile patch: proxyId binds, proxyId null unbinds, direct proxyUri detaches", async () => {
    const { call, service } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call);
    const id = profile["id"] as string;

    const bound = await call("PATCH", `/v1/profiles/${id}`, {
      proxyId: proxy["id"],
    });
    expect(bound.status).toBe(200);
    expect((await service.get(id))?.proxyId).toBe(proxy["id"]);

    const direct = await call("PATCH", `/v1/profiles/${id}`, {
      proxyUri: "http://198.51.100.7:8080",
    });
    expect(direct.status).toBe(200);
    const afterDirect = await service.get(id);
    expect(afterDirect?.proxyUri).toBe("http://198.51.100.7:8080");
    expect(afterDirect?.proxyId).toBeNull();

    await call("PATCH", `/v1/profiles/${id}`, { proxyId: proxy["id"] });
    const unbound = await call("PATCH", `/v1/profiles/${id}`, {
      proxyId: null,
    });
    expect(unbound.status).toBe(200);
    const afterNull = await service.get(id);
    expect(afterNull?.proxyId).toBeNull();
    expect(afterNull?.proxyUri).toBeNull();
  });

  test("connection patch on a proxy bound to a running profile is rejected", async () => {
    const { call, service } = makeGateway();
    const proxy = await createProxy(call);
    const profile = await createProfile(call);
    await call("POST", `/v1/proxies/${proxy["id"]}:bind`, {
      profileId: profile["id"],
    });
    await service.start(profile["id"] as string);
    const res = await call("PATCH", `/v1/proxies/${proxy["id"]}`, {
      host: "other.example.com",
    });
    expect(res.status).toBe(412); // FAILED_PRECONDITION
    const details = (res.body["error"] as Record<string, unknown>)["details"] as Record<
      string,
      unknown
    >[];
    expect(details[0]?.["reason"]).toBe("PROFILE_RUNNING");
    // Nothing was rewritten on the profile.
    const record = await service.get(profile["id"] as string);
    expect(record?.proxyUri).toContain("proxy.example.com");
  });
});
