import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  createBrowserGateway,
  mcpRoutes,
  type BrowserGatewayInput,
  type GatewayIdentity,
} from "../src/index";
import { DefaultBrowserService } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import type { ProfileRecord, ProfileRepo, GeoProbe, Clock } from "@veltab/browser";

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

function makeService() {
  return new DefaultBrowserService({
    host: createFakeHost(),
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
}

async function twoProfiles(service: DefaultBrowserService) {
  const a = await service.create({
    displayName: "Alpha",
    timezone: "auto",
    language: "auto",
    tags: [],
    cameraPassthrough: false,
    start: false,
  });
  const b = await service.create({
    displayName: "Beta",
    timezone: "auto",
    language: "auto",
    tags: [],
    cameraPassthrough: false,
    start: false,
  });
  return { a, b };
}

function gatewayWith(service: DefaultBrowserService, identity: GatewayIdentity) {
  const input: BrowserGatewayInput = {
    service,
    identify: async () => identity,
    toResource: (record, status) => ({
      id: record.id,
      displayName: record.displayName,
      fingerprintSeed: record.seed,
      timezone: record.timezone,
      language: record.language,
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
    screenshot: async () => new Uint8Array([1, 2, 3]),
    selfcheck: async () => [{ name: "ip", status: "pass", detail: "ok" }],
    proxyCheck: async () => ({ ok: true }),
    platformDefaultEngine: async () => "chromium",
  };
  return createBrowserGateway(input);
}

const call = async (app: Hono, method: string, path: string, body?: unknown) => {
  const response = await app.fetch(
    new Request(`http://local${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as never };
};

describe("API-key browser scope (gateway routes)", () => {
  test("scoped identity lists only its browsers and cannot touch others", async () => {
    const service = makeService();
    const { a, b } = await twoProfiles(service);
    const scoped: GatewayIdentity = {
      role: "operator",
      actor: "api-key:key_test",
      canOperate: true,
      profileIds: [a.id],
    };
    const app = gatewayWith(service, scoped);

    const list = await call(app, "GET", "/v1/profiles");
    expect(list.status).toBe(200);
    const profiles = (list.body as { profiles: { id: string }[] }).profiles;
    expect(profiles.map((p) => p.id)).toEqual([a.id]);

    const own = await call(app, "GET", `/v1/profiles/${a.id}`);
    expect(own.status).toBe(200);

    const other = await call(app, "GET", `/v1/profiles/${b.id}`);
    expect(other.status).toBe(403);
    expect(
      (other.body as { error: { details?: { reason: string }[] } }).error.details?.[0]?.reason,
    ).toBe("KEY_PROFILE_SCOPE_DENIED");

    const patch = await call(app, "PATCH", `/v1/profiles/${b.id}`, {
      displayName: "Renamed",
    });
    expect(patch.status).toBe(403);

    const verb = await call(app, "POST", `/v1/profiles/${b.id}:start`);
    expect(verb.status).toBe(403);

    const batch = await call(app, "POST", "/v1/profiles:batch", {
      action: "stop",
      ids: [a.id, b.id],
    });
    expect(batch.status).toBe(200);
    const results = (batch.body as { results: { id: string; ok: boolean }[] }).results;
    expect(results.find((r) => r.id === a.id)?.ok).toBe(true);
    expect(results.find((r) => r.id === b.id)?.ok).toBe(false);
  });

  test("unscoped identity is unrestricted", async () => {
    const service = makeService();
    const { a, b } = await twoProfiles(service);
    void a;
    const app = gatewayWith(service, {
      role: "admin",
      actor: "admin",
      canOperate: true,
    });
    const list = await call(app, "GET", "/v1/profiles");
    expect((list.body as { profiles: unknown[] }).profiles).toHaveLength(2);
    const other = await call(app, "GET", `/v1/profiles/${b.id}`);
    expect(other.status).toBe(200);
  });

  test("empty profileIds means unrestricted", async () => {
    const service = makeService();
    await twoProfiles(service);
    const app = gatewayWith(service, {
      role: "admin",
      actor: "api-key:key_open",
      canOperate: true,
      profileIds: [],
    });
    const list = await call(app, "GET", "/v1/profiles");
    expect((list.body as { profiles: unknown[] }).profiles).toHaveLength(2);
  });
});

describe("API-key browser scope (MCP)", () => {
  test("scoped key cannot operate or list browsers outside its scope", async () => {
    const service = makeService();
    const { a, b } = await twoProfiles(service);
    const app = new Hono();
    app.route(
      "/",
      mcpRoutes({
        service,
        host: createFakeHost(),
        baseUrl: "https://veltab.local",
        identify: async () => ({
          role: "admin",
          actor: "api-key:key_test",
          canOperate: true,
          profileIds: [a.id],
        }),
        takeoverUrl: async (record, mode) =>
          `https://veltab.local/takeover/${record.id}?mode=${mode}`,
      }),
    );
    const rpc = async (name: string, args: Record<string, unknown>) => {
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
      return (await response.json()) as {
        result: { isError?: boolean; content: { text: string }[] };
      };
    };

    const list = await rpc("veltab_list_profiles", {});
    const listed = JSON.parse(list.result.content[0]!.text) as { id: string }[];
    expect(listed.map((p) => p.id)).toEqual([a.id]);

    const denied = await rpc("veltab_start_profile", { id: b.id });
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0]!.text).toContain("not scoped");
  });
});
