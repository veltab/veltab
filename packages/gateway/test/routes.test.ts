import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { BrowserGatewayInput, GatewayIdentity } from "../src/index";
import { createBrowserGateway } from "../src/index";
import { DefaultBrowserService } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import type { ProfileRecord, ProfileRepo, GeoProbe, AuditLog, Clock } from "@veltab/browser";

class MemRepo implements ProfileRepo {
  readonly records = new Map<string, ProfileRecord>();
  async add(profile: ProfileRecord) { this.records.set(profile.id, profile); }
  async get(id: string) { return this.records.get(id) ?? null; }
  async list() { return [...this.records.values()]; }
  async update(profile: ProfileRecord) { this.records.set(profile.id, profile); }
  async remove(id: string) { this.records.delete(id); }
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

function makeGateway(extra?: Partial<BrowserGatewayInput>) {
  const host = createFakeHost();
  const service = new DefaultBrowserService({
    host,
    repo: new MemRepo(),
    geo: fakeGeo,
    audit: { async record() {}, async recent() { return []; } },
    clock: makeClock(),
    defaultEngine: "chromium",
    defaultIdleStopMinutes: 30,
  });
  const identity: GatewayIdentity = { role: "admin", actor: "admin", canOperate: true };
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
    geoDetect: async () => ({ ip: "203.0.113.9" }),
    ...extra,
  };
  const app = createBrowserGateway(input);
  const call = async (method: string, path: string, body?: unknown) => {
    const request = new Request(`http://local${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return app.fetch(request);
  };
  return { app, service, call };
}

describe("gateway /v1", () => {
  test("health + platform", async () => {
    const { call } = makeGateway();
    expect((await call("GET", "/v1/health")).status).toBe(200);
    const platform = await (await call("GET", "/v1/platform")).json() as { defaultEngine: string };
    expect(platform.defaultEngine).toBe("chromium");
  });

  test("create → list → get → patch → delete", async () => {
    const { call } = makeGateway();
    const created = await call("POST", "/v1/profiles", {
      displayName: "gw-1",
      timezone: "auto",
      language: "auto",
    });
    expect(created.status).toBe(201);
    const list = await (await call("GET", "/v1/profiles")).json() as { profiles: { displayName: string }[] };
    expect(list.profiles.map((p) => p.displayName)).toEqual(["gw-1"]);
    const id = (await (await call("GET", "/v1/profiles")).json() as { profiles: { id: string }[] }).profiles[0]!.id;
    const got = await (await call("GET", `/v1/profiles/${id}`)).json() as { profile: { displayName: string } };
    expect(got.profile.displayName).toBe("gw-1");
    const patched = await call("PATCH", `/v1/profiles/${id}`, { displayName: "gw-2" });
    expect(patched.status).toBe(200);
    const deleted = await call("DELETE", `/v1/profiles/${id}`);
    expect(deleted.status).toBe(200);
  });

  test("duplicate create is 409 with the contract reason", async () => {
    const { call } = makeGateway();
    await call("POST", "/v1/profiles", { displayName: "dup", timezone: "UTC", language: "en" });
    const second = await call("POST", "/v1/profiles", { displayName: "dup", timezone: "UTC", language: "en" });
    expect(second.status).toBe(409);
    const body = await second.json() as { error: { status: string; details?: { reason?: string }[] } };
    expect(body.error.status).toBe("ALREADY_EXISTS");
    expect(body.error.details?.[0]?.reason).toBe("PROFILE_NAME_EXISTS");
  });

  test("start :verb route; batch stop", async () => {
    const { call, service } = makeGateway();
    await call("POST", "/v1/profiles", { displayName: "batched", timezone: "UTC", language: "en" });
    const list = await (await call("GET", "/v1/profiles")).json() as { profiles: { id: string }[] };
    const id = list.profiles[0]!.id;
    expect((await call("POST", `/v1/profiles/${id}:start`)).status).toBe(200);
    expect((await service.status(id)).running).toBe(true);
    const batch = await call("POST", "/v1/profiles:batch", { action: "stop", ids: [id] });
    expect(batch.status).toBe(200);
    expect((await service.status(id)).running).toBe(false);
  });

  test("snapshot cap surfaces over the wire", async () => {
    const { call } = makeGateway();
    await call("POST", "/v1/profiles", { displayName: "snapper", timezone: "UTC", language: "en" });
    const list = await (await call("GET", "/v1/profiles")).json() as { profiles: { id: string }[] };
    const id = list.profiles[0]!.id;
    await call("POST", `/v1/profiles/${id}:snapshot`, { label: "one" });
    await call("POST", `/v1/profiles/${id}:snapshot`, { label: "two" });
    const snapshots = await (await call("GET", `/v1/profiles/${id}/snapshots`)).json() as { snapshots: unknown[] };
    expect(snapshots.snapshots.length).toBe(2);
  });

  test("geo endpoint and lease verbs", async () => {
    const { call } = makeGateway();
    await call("POST", "/v1/profiles", { displayName: "leased", timezone: "UTC", language: "en" });
    const list = await (await call("GET", "/v1/profiles")).json() as { profiles: { id: string }[] };
    const id = list.profiles[0]!.id;
    expect((await call("GET", "/v1/geo")).status).toBe(200);
    const lease = await call("POST", `/v1/profiles/${id}:lease`, { action: "acquire" });
    expect(lease.status).toBe(200);
    const conflict = await call("POST", `/v1/profiles/${id}:lease`, { action: "acquire" });
    // Same holder re-acquires; a different holder would 412.
    expect(conflict.status).toBe(200);
  });

  test("404 shape for unknown profiles", async () => {
    const { call } = makeGateway();
    const response = await call("GET", "/v1/profiles/nope");
    expect(response.status).toBe(404);
    const body = await response.json() as { error: { status: string } };
    expect(body.error.status).toBe("NOT_FOUND");
  });
});

describe("gateway notify + profileChanged hooks", () => {
  test("start/stop verbs fire notify with cloud event names", async () => {
    const notified: { event: string; name: string }[] = [];
    const { call } = makeGateway({
      notify: (event, record) => {
        notified.push({ event, name: record.displayName });
      },
    });
    const created = await call("POST", "/v1/profiles", {
      displayName: "hook-1",
      timezone: "UTC",
      language: "en",
    });
    const { profile } = (await created.json()) as { profile: { id: string } };
    await call("POST", `/v1/profiles/${profile.id}:start`, {});
    await call("POST", `/v1/profiles/${profile.id}:stop`, {});
    expect(notified).toEqual([
      { event: "profile_started", name: "hook-1" },
      { event: "profile_stopped", name: "hook-1" },
    ]);
  });

  test("force lease fires lease_force_acquired; acquire/release fire profileChanged", async () => {
    const notified: string[] = [];
    const changed: string[] = [];
    const { call } = makeGateway({
      notify: (event) => {
        notified.push(event);
      },
      profileChanged: (profileId) => {
        changed.push(profileId);
      },
    });
    const created = await call("POST", "/v1/profiles", {
      displayName: "hook-2",
      timezone: "UTC",
      language: "en",
    });
    const { profile } = (await created.json()) as { profile: { id: string } };
    await call("POST", `/v1/profiles/${profile.id}:lease`, { action: "acquire" });
    expect(notified).toEqual([]);
    expect(changed).toEqual([profile.id]);
    await call("POST", `/v1/profiles/${profile.id}:lease`, {
      action: "acquire",
      force: true,
    });
    expect(notified).toEqual(["lease_force_acquired"]);
    await call("POST", `/v1/profiles/${profile.id}:lease`, { action: "release" });
    expect(changed).toEqual([profile.id, profile.id, profile.id]);
  });

  test("batch start/stop fire notify per profile", async () => {
    const notified: string[] = [];
    const { call } = makeGateway({
      notify: (event) => {
        notified.push(event);
      },
    });
    await call("POST", "/v1/profiles", {
      displayName: "hook-3",
      timezone: "UTC",
      language: "en",
    });
    await call("POST", "/v1/profiles:batch", { action: "start" });
    await call("POST", "/v1/profiles:batch", { action: "stop" });
    expect(notified).toEqual(["profile_started", "profile_stopped"]);
  });
});

describe("gateway screenshot frame versions", () => {
  type Call = (m: string, p: string, b?: unknown) => Promise<Response>;
  async function profileId(call: Call) {
    await call("POST", "/v1/profiles", {
      displayName: "shot-1",
      timezone: "UTC",
      language: "en",
    });
    const list = await (await call("GET", "/v1/profiles")).json() as {
      profiles: { id: string }[];
    };
    return list.profiles[0]!.id;
  }

  test("version route serves the frame version as tiny JSON", async () => {
    const { call } = makeGateway({
      screenshotVersion: async () => "boot42.7",
    });
    const id = await profileId(call);
    const response = await call("GET", `/v1/profiles/${id}/screenshot/version`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: "boot42.7" });
  });

  test("version route 412s when the profile reports no version", async () => {
    const { call } = makeGateway({ screenshotVersion: async () => null });
    const id = await profileId(call);
    const response = await call("GET", `/v1/profiles/${id}/screenshot/version`);
    expect(response.status).toBe(412);
  });

  test("screenshot answers 304 to a matching If-None-Match, without capturing", async () => {
    let captures = 0;
    const { app, call } = makeGateway({
      screenshotVersion: async () => "boot42.7",
      screenshot: async () => {
        captures++;
        return new Uint8Array([1, 2, 3]);
      },
    });
    const id = await profileId(call);
    const fresh = await app.fetch(
      new Request(`http://local/v1/profiles/${id}/screenshot`, {
        headers: { "if-none-match": "\"boot42.7\"" },
      }),
    );
    expect(fresh.status).toBe(304);
    expect(captures).toBe(0);
    const stale = await app.fetch(
      new Request(`http://local/v1/profiles/${id}/screenshot`, {
        headers: { "if-none-match": "\"boot42.6\"" },
      }),
    );
    expect(stale.status).toBe(200);
    expect(stale.headers.get("etag")).toBe("\"boot42.7\"");
    expect(captures).toBe(1);
  });

  test("?variant=thumb prefers the thumb dep when the edition has one", async () => {
    const { call } = makeGateway({
      screenshotVersion: async () => "boot42.7",
      screenshotThumb: async () => new Uint8Array([9, 9]),
    });
    const id = await profileId(call);
    const thumb = await call("GET", `/v1/profiles/${id}/screenshot?variant=thumb`);
    expect(thumb.status).toBe(200);
    expect(new Uint8Array(await thumb.arrayBuffer())).toEqual(
      new Uint8Array([9, 9]),
    );
    const full = await call("GET", `/v1/profiles/${id}/screenshot`);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });
});
