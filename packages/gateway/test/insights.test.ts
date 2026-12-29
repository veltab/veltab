import { describe, expect, test } from "bun:test";
import type { BrowserGatewayInput, GatewayIdentity, ProfileOperationEntry } from "../src/index";
import { createBrowserGateway } from "../src/index";
import { DefaultBrowserService } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import type { ProfileRecord, ProfileRepo, GeoProbe, AuditLog, Clock } from "@veltab/browser";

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

function makeGateway() {
  const host = createFakeHost();
  const service = new DefaultBrowserService({
    host,
    repo: new MemRepo(),
    geo: fakeGeo,
    audit: {
      async record() {},
      async recent() {
        return [];
      },
    } as AuditLog,
    clock: makeClock(),
    defaultEngine: "chromium",
    defaultIdleStopMinutes: 30,
  });
  // Newest-first store, mirroring the edition logs' list contract.
  const store: ProfileOperationEntry[] = [];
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
    screenshot: async () => null,
    selfcheck: async () => [],
    proxyCheck: async () => ({ ok: true }),
    platformDefaultEngine: async () => "chromium",
    operations: {
      async record(entry) {
        store.unshift(entry);
      },
      async list(profileId, limit) {
        return store.filter((entry) => entry.profileId === profileId).slice(0, limit);
      },
    },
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
  return { service, call, store };
}

function entry(
  partial: Partial<ProfileOperationEntry> & { profileId: string },
): ProfileOperationEntry {
  return {
    id: `op-${Math.random().toString(36).slice(2, 8)}`,
    kind: "start",
    status: "ok",
    latencyMs: 100,
    actor: "admin",
    at: new Date().toISOString(),
    ...partial,
  };
}

describe("gateway insights routes", () => {
  test("operations route serves the store newest-first with a limit", async () => {
    const { call, service, store } = makeGateway();
    const record = await service.create({
      displayName: "metered",
      timezone: "UTC",
      language: "en",
    });
    const now = new Date().toISOString();
    store.push(
      entry({ profileId: record.id, latencyMs: 10, at: now }),
      entry({ profileId: record.id, latencyMs: 20, at: now }),
      entry({ profileId: record.id, latencyMs: 30, at: now }),
      entry({ profileId: "someone-else", latencyMs: 99, at: now }),
    );
    // Store contract is newest-first; emulate by reversing pushes.
    store.reverse();
    const body = (await (
      await call("GET", `/v1/profiles/${record.id}/operations?limit=2`)
    ).json()) as { operations: { latencyMs: number | null }[] };
    expect(body.operations.map((op) => op.latencyMs)).toEqual([30, 20]);
  });

  test("metrics aggregates the last 24h only", async () => {
    const { call, service, store } = makeGateway();
    const record = await service.create({
      displayName: "aggregated",
      timezone: "UTC",
      language: "en",
    });
    const now = Date.now();
    store.push(
      entry({ profileId: record.id, latencyMs: 100, at: new Date(now - 60_000).toISOString() }),
      entry({
        profileId: record.id,
        kind: "stop",
        status: "error",
        latencyMs: 300,
        at: new Date(now - 120_000).toISOString(),
      }),
      // Older than 24h: excluded from the aggregates.
      entry({
        profileId: record.id,
        status: "error",
        latencyMs: 999,
        at: new Date(now - 25 * 3600_000).toISOString(),
      }),
    );
    const metrics = (await (await call("GET", `/v1/profiles/${record.id}/metrics`)).json()) as {
      operationsLast24h: number;
      operationsErrors24h: number;
      avgOperationLatencyMs: number | null;
      p95OperationLatencyMs: number | null;
      disk: unknown;
      resources: unknown;
      state: string;
    };
    expect(metrics.operationsLast24h).toBe(2);
    expect(metrics.operationsErrors24h).toBe(1);
    expect(metrics.avgOperationLatencyMs).toBe(200);
    expect(metrics.p95OperationLatencyMs).toBe(300);
    // Stopped profile: disk and resources stay null, never invented.
    expect(metrics.state).toBe("stopped");
    expect(metrics.disk).toBeNull();
    expect(metrics.resources).toBeNull();
  });

  test("verb commands are recorded, including failures", async () => {
    const { call, service, store } = makeGateway();
    const record = await service.create({
      displayName: "recorded",
      timezone: "UTC",
      language: "en",
    });
    await call("POST", `/v1/profiles/${record.id}:start`);
    await call("POST", `/v1/profiles/${record.id}:lease`, { action: "bogus" });
    const kinds = store.map((row) => `${row.kind}:${row.status}`);
    expect(kinds).toContain("start:ok");
    // The bogus lease action falls through to a snapshot response in
    // the shared gateway (200), so it records as ok; a hard failure
    // (unknown profile) records as error instead:
    await call("POST", "/v1/profiles/missing:start");
    expect(store.some((row) => row.kind === "start" && row.status === "error")).toBe(true);
    expect(store.every((row) => typeof row.latencyMs === "number")).toBe(true);
  });

  test("stream-events appends a sanitized client event to the stream", async () => {
    const { call, service, store } = makeGateway();
    const record = await service.create({
      displayName: "streamed",
      timezone: "UTC",
      language: "en",
    });
    const response = await call("POST", `/v1/profiles/${record.id}/stream-events`, {
      kind: "streamDisconnect",
      status: "error",
      detail: {
        reason: "x".repeat(500),
        code: 1006,
        clean: false,
        autoReconnect: true,
        secondsConnected: 812.6,
        attempt: 1,
        // Not on the allowlist: dropped, never stored.
        sessionToken: "must-not-be-stored",
        nested: { nope: true },
      },
    });
    expect(response.status).toBe(200);
    const row = store.find((candidate) => candidate.kind === "streamDisconnect");
    expect(row).toBeDefined();
    expect(row!.profileId).toBe(record.id);
    expect(row!.status).toBe("error");
    expect(row!.latencyMs).toBeNull();
    expect(row!.actor).toBe("admin");
    expect(row!.detail).toEqual({
      reason: "x".repeat(200),
      code: 1006,
      clean: false,
      autoReconnect: true,
      secondsConnected: 813,
      attempt: 1,
    });
    // And it reads back through the operations route.
    const body = (await (
      await call("GET", `/v1/profiles/${record.id}/operations`)
    ).json()) as { operations: { kind: string }[] };
    expect(body.operations.map((op) => op.kind)).toContain("streamDisconnect");
  });

  test("stream-events rejects forged kinds and unknown profiles", async () => {
    const { call, service, store } = makeGateway();
    const record = await service.create({
      displayName: "guarded",
      timezone: "UTC",
      language: "en",
    });
    const forged = await call("POST", `/v1/profiles/${record.id}/stream-events`, {
      kind: "start",
      status: "ok",
      detail: {},
    });
    expect(forged.status).toBe(400);
    const badStatus = await call("POST", `/v1/profiles/${record.id}/stream-events`, {
      kind: "streamRecovered",
      status: "bogus",
      detail: {},
    });
    expect(badStatus.status).toBe(400);
    const missing = await call("POST", "/v1/profiles/missing/stream-events", {
      kind: "streamRecovered",
      status: "ok",
      detail: { recoveredBy: "client", downSeconds: 7 },
    });
    expect(missing.status).toBe(404);
    expect(store.filter((row) => row.kind.startsWith("stream"))).toEqual([]);
  });
});
