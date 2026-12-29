/**
 * End-to-end wiring evidence for the local edition's gateway
 * assembly (the same deps main.ts injects): FPB1 backup codec,
 * the operation stream behind operations/metrics, proxy-while-
 * running, and the list search/pagination the console now uses.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultBrowserService } from "@veltab/browser";
import type { AuditLog, Clock, GeoProbe, ProfileRecord, ProfileRepo } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import { createBrowserGateway, type GatewayIdentity } from "@veltab/gateway";
import { fpb1BackupCodec } from "../src/local/backup-codec";
import { JsonlOperationLog } from "../src/local/operations";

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

const audit: AuditLog = {
  async record() {},
  async recent() {
    return [];
  },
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

function makeApp() {
  const host = createFakeHost();
  const service = new DefaultBrowserService({
    host,
    repo: new MemRepo(),
    geo: fakeGeo,
    audit,
    clock: makeClock(),
    defaultEngine: "chromium",
    defaultIdleStopMinutes: 30,
  });
  const operations = new JsonlOperationLog(mkdtempSync(join(tmpdir(), "veltab-ops-")));
  const identity: GatewayIdentity = { role: "admin", actor: "admin", canOperate: true };
  const app = createBrowserGateway({
    service,
    identify: async () => identity,
    // Mirrors apps/veltab/src/main.ts toResource for the fields
    // this batch wires up.
    toResource: (record, status) => ({
      id: record.id,
      displayName: record.displayName,
      fingerprintSeed: record.seed,
      timezone: record.timezone,
      language: record.language,
      proxyUri: record.proxyUri,
      tags: record.tags,
      platform: record.platform,
      screenSize: record.screenOverride ?? undefined,
      cameraPassthrough: record.cameraPassthrough,
      idleStopMinutes: record.idleStopMinutes,
      autoSnapshotHours: record.autoSnapshotHours ?? null,
      pinned: record.pinned,
      engine: record.engine === "" ? "chromium" : record.engine,
      state: status?.running ? "running" : "stopped",
      controller: status?.lease.controller ?? "idle",
      createTime: record.createdAt,
      startedAt: status?.startedAt ?? null,
    }),
    takeoverUrl: async (record, _identity, mode) => ({
      url: `/takeover/${record.id}?mode=${mode}`,
      mode,
    }),
    screenshot: async () => null,
    selfcheck: async () => [],
    proxyCheck: async () => ({ ok: true }),
    platformDefaultEngine: async () => "chromium",
    backupCodec: fpb1BackupCodec,
    operations,
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const request = new Request(`http://local${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return app.fetch(request);
  };
  const createProfile = async (displayName: string) => {
    const response = await call("POST", "/v1/profiles", {
      displayName,
      timezone: "UTC",
      language: "en",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { profile: { id: string } };
    return body.profile.id;
  };
  const importCall = async (data: Uint8Array, password: string) => {
    const form = new FormData();
    form.set("file", new File([data as BlobPart], "backup.bin"));
    form.set("password", password);
    return app.fetch(new Request("http://local/v1/backup:import", { method: "POST", body: form }));
  };
  return { app, service, call, createProfile, importCall };
}

describe("backup password encryption (gap 4)", () => {
  test("export with a password is really encrypted and imports back", async () => {
    const { call, createProfile, importCall } = makeApp();
    const id = await createProfile("vaulted");

    const exported = await call("POST", "/v1/backup:export", { password: "s3cret" });
    expect(exported.status).toBe(200);
    const sealed = new Uint8Array(await exported.arrayBuffer());
    expect(new TextDecoder().decode(sealed.subarray(0, 4))).toBe("FPB1");

    // Wrong password: explicit 400, not a silent or 500 failure.
    const wrongResponse = await importCall(sealed, "nope");
    expect(wrongResponse.status).toBe(400);
    const wrongBody = (await wrongResponse.json()) as { error: { message: string } };
    expect(wrongBody.error.message).toBe("wrong backup password");

    // Delete, then restore from the encrypted archive.
    expect((await call("DELETE", `/v1/profiles/${id}`)).status).toBe(200);
    const restored = await importCall(sealed, "s3cret");
    expect(restored.status).toBe(200);
    const restoredBody = (await restored.json()) as { restored: number };
    expect(restoredBody.restored).toBe(1);
    const list = (await (await call("GET", "/v1/profiles")).json()) as {
      profiles: { displayName: string }[];
    };
    expect(list.profiles.map((p) => p.displayName)).toEqual(["vaulted"]);
  });

  test("export without a password stays a plain archive and imports", async () => {
    const { call, createProfile, importCall } = makeApp();
    const id = await createProfile("plain");
    const exported = await call("POST", "/v1/backup:export", {});
    const plain = new Uint8Array(await exported.arrayBuffer());
    expect(new TextDecoder().decode(plain.subarray(0, 4))).not.toBe("FPB1");
    expect(plain[0]).toBe(0x1f); // gzip
    expect(plain[1]).toBe(0x8b);
    expect((await call("DELETE", `/v1/profiles/${id}`)).status).toBe(200);
    const restored = await importCall(plain, "");
    expect(restored.status).toBe(200);
    expect(((await restored.json()) as { restored: number }).restored).toBe(1);
  });
});

describe("runtime insights (gap 5)", () => {
  test("verb commands land in the operation stream and metrics aggregate them", async () => {
    const { call, createProfile } = makeApp();
    const id = await createProfile("insightful");
    expect((await call("POST", `/v1/profiles/${id}:start`)).status).toBe(200);

    const ops = (await (await call("GET", `/v1/profiles/${id}/operations`)).json()) as {
      operations: { kind: string; status: string; actor: string | null }[];
    };
    expect(ops.operations.length).toBeGreaterThanOrEqual(1);
    expect(ops.operations[0]!.kind).toBe("start");
    expect(ops.operations[0]!.status).toBe("ok");
    expect(ops.operations[0]!.actor).toBe("admin");

    const metrics = (await (await call("GET", `/v1/profiles/${id}/metrics`)).json()) as {
      profileId: string;
      state: string;
      operationsLast24h: number;
      avgOperationLatencyMs: number | null;
      statusLatencyMs: number | null;
    };
    expect(metrics.profileId).toBe(id);
    expect(metrics.state).toBe("running");
    expect(metrics.operationsLast24h).toBeGreaterThanOrEqual(1);
    expect(metrics.avgOperationLatencyMs).not.toBeNull();
    expect(metrics.statusLatencyMs).not.toBeNull();
  });

  test("operations for an unknown profile are 404", async () => {
    const { call } = makeApp();
    expect((await call("GET", "/v1/profiles/nope/operations")).status).toBe(404);
    expect((await call("GET", "/v1/profiles/nope/metrics")).status).toBe(404);
  });
});

describe("proxy while running (gap 14)", () => {
  test("PATCH proxy on a running profile saves it and reports restartRequired", async () => {
    const { call, createProfile, service } = makeApp();
    const id = await createProfile("proxy-runner");
    await call("POST", `/v1/profiles/${id}:start`);

    const patched = await call("PATCH", `/v1/profiles/${id}`, {
      proxyUri: "socks5://proxy.example.com:1080",
    });
    expect(patched.status).toBe(200);
    const body = (await patched.json()) as { restartRequired?: boolean };
    expect(body.restartRequired).toBe(true);
    expect((await service.get(id))?.proxyUri).toBe("socks5://proxy.example.com:1080");

    // Same value again: no change, no restart flag.
    const again = await call("PATCH", `/v1/profiles/${id}`, {
      proxyUri: "socks5://proxy.example.com:1080",
    });
    expect(((await again.json()) as { restartRequired?: boolean }).restartRequired).toBeUndefined();

    // Stopped: saved without the flag.
    await call("POST", `/v1/profiles/${id}:stop`);
    const stopped = await call("PATCH", `/v1/profiles/${id}`, {
      proxyUri: "socks5://other.example.com:1080",
    });
    expect(
      ((await stopped.json()) as { restartRequired?: boolean }).restartRequired,
    ).toBeUndefined();
  });
});

describe("list search + pagination (gap 8)", () => {
  test("q filters server-side and page_token walks the pages", async () => {
    const { call, createProfile } = makeApp();
    await createProfile("alpha");
    await createProfile("beta");
    await createProfile("alphabet");

    const filtered = (await (await call("GET", "/v1/profiles?q=alpha")).json()) as {
      profiles: unknown[];
      totalSize: number;
    };
    expect(filtered.totalSize).toBe(2);
    expect(filtered.profiles.length).toBe(2);

    const page1 = (await (await call("GET", "/v1/profiles?page_size=2")).json()) as {
      profiles: unknown[];
      nextPageToken: string | null;
    };
    expect(page1.profiles.length).toBe(2);
    expect(page1.nextPageToken).not.toBeNull();
    const page2 = (await (
      await call("GET", `/v1/profiles?page_size=2&page_token=${page1.nextPageToken}`)
    ).json()) as { profiles: unknown[]; nextPageToken: string | null };
    expect(page2.profiles.length).toBe(1);
    expect(page2.nextPageToken).toBeNull();
  });
});

describe("settings echo (gaps 9 + 11)", () => {
  test("cameraPassthrough and screen round-trip through the resource", async () => {
    const { call } = makeApp();
    const created = await call("POST", "/v1/profiles", {
      displayName: "cam-screen",
      timezone: "UTC",
      language: "en",
      cameraPassthrough: true,
      platform: "macos",
      screen: "1920x1080",
    });
    expect(created.status).toBe(201);
    const profile = (
      (await created.json()) as {
        profile: {
          id: string;
          cameraPassthrough: boolean;
          screenSize?: string;
          platform: string;
        };
      }
    ).profile;
    expect(profile.cameraPassthrough).toBe(true);
    expect(profile.screenSize).toBe("1920x1080");
    // The create body asked for macos, but the platform is fixed
    // to windows at creation (ADR-0048); the field is not read.
    expect(profile.platform).toBe("windows");
    const patched = await call("PATCH", `/v1/profiles/${profile.id}`, {
      cameraPassthrough: false,
      screen: "1280x720",
    });
    const after = (
      (await patched.json()) as {
        profile: { cameraPassthrough: boolean; screenSize?: string };
      }
    ).profile;
    expect(after.cameraPassthrough).toBe(false);
    expect(after.screenSize).toBe("1280x720");
  });
});

describe("settings echo (gaps 10 + 12)", () => {
  test("autoSnapshotHours and pinned round-trip through the resource", async () => {
    const { call, createProfile } = makeApp();
    const id = await createProfile("settings");
    const patched = await call("PATCH", `/v1/profiles/${id}`, {
      autoSnapshotHours: 12,
      pinned: true,
    });
    expect(patched.status).toBe(200);
    const got = (await (await call("GET", `/v1/profiles/${id}`)).json()) as {
      profile: { autoSnapshotHours: number | null; pinned?: boolean };
    };
    expect(got.profile.autoSnapshotHours).toBe(12);
    expect(got.profile.pinned).toBe(true);
  });
});
