import { describe, expect, test } from "bun:test";
import { zipSync, strToU8 } from "fflate";
import type { AuditLog, BrowserServiceDeps, Clock, GeoProbe, ProfileRepo } from "../src/ports";
import { DefaultBrowserService } from "../src/service";
import { gpuPersonaFor } from "../src/gpu-persona";
import { createFakeHost, type ProfileData } from "@veltab/host";
import type { ProfileRecord } from "../src/model";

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
    return [...this.records.values()].find((record) => record.displayName === name) ?? null;
  }
}

const fakeGeo: GeoProbe = {
  async detect() {
    return { ip: "203.0.113.9", timezone: "Europe/Paris", language: "fr-FR" };
  },
  async assertProxyAllowed(proxyUri: string, allowPrivate: boolean) {
    const host = new URL(proxyUri).hostname;
    if (
      !allowPrivate &&
      (host === "localhost" ||
        host === "127.0.0.1" ||
        host === "10.0.0.1" ||
        host.endsWith(".internal"))
    ) {
      throw new Error(`private proxy host ${host} is not allowed`);
    }
  },
};

function makeClock(): Clock {
  let counter = 0;
  return {
    now: () => Date.now(),
    iso: () => new Date().toISOString(),
    randomId: () => `id${(++counter).toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    randomToken: (bytes: number) => "t".repeat(bytes),
  };
}

function makeAudit() {
  const entries: { actor: string; action: string; detail?: string | null }[] = [];
  const log: AuditLog = {
    async record(entry) {
      entries.push(entry);
    },
    async recent(limit: number) {
      return entries.slice(-limit);
    },
  };
  return { log, entries };
}

function makeService(caps: { dataPersistsWhenStopped?: boolean } = {}) {
  const host = createFakeHost(caps);
  const repo = new MemRepo();
  const { log, entries } = makeAudit();
  const service = new DefaultBrowserService({
    host,
    repo,
    geo: fakeGeo,
    audit: log,
    clock: makeClock(),
    defaultEngine: "chromium",
    defaultIdleStopMinutes: 30,
  });
  return { service, repo, host, auditEntries: entries };
}

async function createStarted(
  service: DefaultBrowserService,
  overrides: Partial<Parameters<DefaultBrowserService["create"]>[0]> = {},
): Promise<ProfileRecord> {
  const record = await service.create({
    displayName: "shop-01",
    timezone: "auto",
    language: "auto",
    ...overrides,
  });
  await service.start(record.id);
  return record;
}

// ----------------------------------------------------------------

describe("BrowserService lifecycle", () => {
  test("create validates, calibrates locale from exit IP, persists", async () => {
    const { service, repo } = makeService();
    const record = await service.create({
      displayName: "shop-01",
      timezone: "auto",
      language: "auto",
    });
    expect(record.timezone).toBe("Europe/Paris");
    expect(record.language).toBe("fr-FR");
    expect(record.seed).toBeGreaterThan(0);
    expect(record.engine).toBe("");
    expect(await repo.byName("shop-01")).not.toBeNull();
  });

  test("create rejects duplicate names, bad seeds, private proxies", async () => {
    const { service } = makeService();
    await service.create({ displayName: "dup", timezone: "UTC", language: "en" });
    await expect(
      service.create({ displayName: "dup", timezone: "UTC", language: "en" }),
    ).rejects.toThrow("profile name already exists");
    await expect(
      service.create({ displayName: "bad-seed", timezone: "UTC", language: "en", seed: 0 }),
    ).rejects.toThrow("seed must be in");
    await expect(
      service.create({
        displayName: "private",
        timezone: "UTC",
        language: "en",
        proxyUri: "socks5://127.0.0.1:1080",
      }),
    ).rejects.toThrow("not allowed");
    await expect(
      service.create({
        displayName: "masked",
        timezone: "UTC",
        language: "en",
        proxyUri: "socks5://***@proxy:1080",
      }),
    ).rejects.toThrow("masked");
  });

  test("start brings the instance up ready; stop snapshots ephemeral data", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: false });
    const record = await createStarted(service);
    const instance = await host.runtime.inspect(`fp-${record.id}`);
    expect(instance?.running).toBe(true);
    const status = await service.status(record.id);
    expect(status.ready).toBe(true);
    expect(status.lease.controller).toBe("idle");
    await service.stop(record.id);
    const stopped = await host.runtime.inspect(`fp-${record.id}`);
    expect(stopped?.running).toBe(false);
    // Ephemeral stop snapshots /data into the blob store.
    const blob = await host.blobs.get(`profiles/${record.id}/data.tar.gz`);
    expect(blob).not.toBeNull();
    expect(blob!.byteLength).toBeGreaterThan(0);
  });

  test("status rejects unknown profiles", async () => {
    const { service } = makeService();
    await expect(service.status("missing")).rejects.toThrow("profile not found");
  });

  test("update blocks launch-time fields while running", async () => {
    const { service } = makeService();
    const record = await createStarted(service);
    await expect(service.update(record.id, { screenOverride: "1280x720" })).rejects.toThrow(
      "stop the profile",
    );
    await expect(service.update(record.id, { cameraPassthrough: true })).rejects.toThrow(
      "stop the profile",
    );
    await service.update(record.id, { displayName: "renamed" });
    expect((await service.get(record.id))?.displayName).toBe("renamed");
  });

  test("update saves a new proxy while running (applies at next start)", async () => {
    const { service } = makeService();
    const record = await createStarted(service);
    const updated = await service.update(record.id, {
      proxyUri: "socks5://proxy.example.com:1080",
    });
    expect(updated.proxyUri).toBe("socks5://proxy.example.com:1080");
    expect((await service.get(record.id))?.proxyUri).toBe("socks5://proxy.example.com:1080");
    // Clearing the proxy while running is allowed too.
    const cleared = await service.update(record.id, { proxyUri: null });
    expect(cleared.proxyUri).toBeNull();
  });

  test("remove tears down instance and blobs", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: false });
    const record = await createStarted(service);
    await service.createSnapshot(record.id, "before");
    await service.remove(record.id, { deleteData: true });
    expect(await host.runtime.inspect(`fp-${record.id}`)).toBeNull();
    expect(await service.get(record.id)).toBeNull();
    expect((await service.listSnapshots(record.id)).length).toBe(0);
  });

  test("tick stops idle profiles and reaps orphans", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service, { displayName: "idle-me" });
    // Force idle: push lastActivityAt far into the past.
    service.leases.entries.set(record.id, {
      ...(service.leases.entries.get(record.id) ?? {
        holder: "",
        expiresAt: 0,
        viewers: 0,
        cdpConns: 0,
        watchers: {},
        lastAutomationAt: 0,
      }),
      lastActivityAt: Date.now() - 61 * 60_000,
    });
    await service.tick();
    const instance = await host.runtime.inspect(`fp-${record.id}`);
    expect(instance?.running).toBe(false);
  });

  test("tick takes a scheduled snapshot when autoSnapshotHours is due", async () => {
    const { service, repo } = makeService();
    const record = await createStarted(service, { displayName: "sched-due" });
    const stored = repo.records.get(record.id)!;
    stored.autoSnapshotHours = 24;
    stored.createdAt = new Date(Date.now() - 48 * 3_600_000).toISOString();
    await service.tick();
    const snapshots = await service.listSnapshots(record.id);
    expect(snapshots.length).toBe(1);
    expect(snapshots[0]!.name).toContain("-scheduled-");
    expect(repo.records.get(record.id)?.lastAutoSnapshotAt).toBeTruthy();
    // Not due again on the next tick.
    await service.tick();
    expect((await service.listSnapshots(record.id)).length).toBe(1);
  });

  test("tick skips scheduled snapshots that are not due or disabled", async () => {
    const { service, repo } = makeService();
    const record = await createStarted(service, { displayName: "sched-not-due" });
    repo.records.get(record.id)!.autoSnapshotHours = 24;
    await service.tick();
    expect((await service.listSnapshots(record.id)).length).toBe(0);
    const off = await service.create({
      displayName: "sched-off",
      timezone: "auto",
      language: "auto",
    });
    repo.records.get(off.id)!.createdAt = new Date(Date.now() - 96 * 3_600_000).toISOString();
    await service.tick();
    expect((await service.listSnapshots(off.id)).length).toBe(0);
  });

  test("tick prunes scheduled snapshots to the newest seven", async () => {
    const { service, repo } = makeService();
    const record = await createStarted(service, { displayName: "sched-prune" });
    for (let i = 0; i < 7; i++) {
      // Distinct stamps: snapshot names embed the creation time.
      await new Promise((resolve) => setTimeout(resolve, 2));
      await service.createSnapshot(record.id, "scheduled");
    }
    const stored = repo.records.get(record.id)!;
    stored.autoSnapshotHours = 1;
    stored.lastAutoSnapshotAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await service.tick();
    const snapshots = await service.listSnapshots(record.id);
    expect(snapshots.length).toBe(7);
    expect(snapshots.every((s) => s.name.includes("-scheduled-"))).toBe(true);
  });
});

describe("lifecycle transitional states", () => {
  /** A one-shot gate a wrapped runtime call waits behind. */
  function gate() {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { wait, release };
  }

  test("status reports starting while the runtime start is in flight", async () => {
    const { service, host } = makeService();
    const record = await service.create({
      displayName: "shop-01",
      timezone: "UTC",
      language: "en",
    });
    expect((await service.status(record.id)).state).toBe("stopped");

    const hold = gate();
    const runtime = host.runtime;
    const innerStart = runtime.start.bind(runtime);
    runtime.start = async (spec) => {
      await hold.wait;
      return innerStart(spec);
    };
    const starting = service.start(record.id);
    // The container does not exist yet, but the start the service
    // is performing is already the truthful state.
    const during = await service.status(record.id);
    expect(during.state).toBe("starting");
    expect(during.running).toBe(false);
    hold.release();
    await starting;
    const after = await service.status(record.id);
    expect(after.state).toBe("running");
    expect(after.running).toBe(true);
  });

  test("status reports stopping while the runtime stop is in flight", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service);

    const hold = gate();
    const runtime = host.runtime;
    const innerStop = runtime.stop.bind(runtime);
    runtime.stop = async (ref) => {
      await hold.wait;
      return innerStop(ref);
    };
    const stopping = service.stop(record.id);
    // The container is still up; the in-flight stop is the state.
    const during = await service.status(record.id);
    expect(during.state).toBe("stopping");
    expect(during.running).toBe(true);
    hold.release();
    await stopping;
    expect((await service.status(record.id)).state).toBe("stopped");
  });

  test("a restart (stop then start) passes through stopping and starting", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service);
    await service.stop(record.id);
    expect((await service.status(record.id)).state).toBe("stopped");

    const hold = gate();
    const runtime = host.runtime;
    const innerStart = runtime.start.bind(runtime);
    runtime.start = async (spec) => {
      await hold.wait;
      return innerStart(spec);
    };
    const restarting = service.start(record.id);
    expect((await service.status(record.id)).state).toBe("starting");
    hold.release();
    await restarting;
    expect((await service.status(record.id)).state).toBe("running");
  });

  test("a failed start clears the transition instead of sticking", async () => {
    const { service, host } = makeService();
    const record = await service.create({
      displayName: "shop-01",
      timezone: "UTC",
      language: "en",
    });
    host.runtime.startFailures = 1;
    await expect(service.start(record.id)).rejects.toThrow("fake start failure");
    const status = await service.status(record.id);
    expect(status.state).toBe("stopped");
    expect(status.running).toBe(false);
  });
});

describe("sidecar token access", () => {
  test("dataAccessFor passes the start token to host.data", async () => {
    const { service, host } = makeService();
    const tokens: Array<string | undefined> = [];
    const originalData = host.data.bind(host);
    host.data = async (ref, opts) => {
      tokens.push(opts?.snapshotToken);
      return originalData(ref, opts);
    };
    const record = await createStarted(service);
    tokens.length = 0;
    const data = await service.dataAccessFor(record.id);
    expect(data).toBeDefined();
    expect(tokens).toEqual(["t".repeat(24)]);
    await expect(service.dataAccessFor("missing")).rejects.toThrow("profile not found");
  });

  test("noteSnapshotToken supplies the external token and forgetSnapshotToken clears it", async () => {
    const { service, host } = makeService();
    const tokens: Array<string | undefined> = [];
    const originalData = host.data.bind(host);
    host.data = async (ref, opts) => {
      tokens.push(opts?.snapshotToken);
      return originalData(ref, opts);
    };
    const record = await createStarted(service);
    service.noteSnapshotToken(record.id, "external-token");
    tokens.length = 0;
    await service.dataAccessFor(record.id);
    expect(tokens).toEqual(["external-token"]);
    service.forgetSnapshotToken(record.id);
    tokens.length = 0;
    await service.dataAccessFor(record.id);
    expect(tokens).toEqual([undefined]);
  });

  test("snapshotTokenFor reflects noteSnapshotToken and forgetSnapshotToken", async () => {
    const { service } = makeService();
    const record = await createStarted(service);
    expect(service.snapshotTokenFor(record.id)).toBe("t".repeat(24));
    service.noteSnapshotToken(record.id, "external-token");
    expect(service.snapshotTokenFor(record.id)).toBe("external-token");
    service.forgetSnapshotToken(record.id);
    expect(service.snapshotTokenFor(record.id)).toBeUndefined();
  });

  test("readDataArchive and restoreDataArchive use the token-aware path", async () => {
    const { service, host } = makeService();
    const tokens: Array<string | undefined> = [];
    const originalData = host.data.bind(host);
    host.data = async (ref, opts) => {
      tokens.push(opts?.snapshotToken);
      return originalData(ref, opts);
    };
    const record = await createStarted(service);
    tokens.length = 0;
    const archive = await service.readDataArchive(record.id);
    expect(archive.byteLength).toBeGreaterThan(0);
    expect(tokens.every((token) => token === "t".repeat(24))).toBe(true);
    await service.restoreDataArchive(record.id, archive);
  });

  test("readData prefers the token reported by the running instance over the map", async () => {
    const { service, host } = makeService();
    const tokens: Array<string | undefined> = [];
    const originalData = host.data.bind(host);
    host.data = async (ref, opts) => {
      tokens.push(opts?.snapshotToken);
      return originalData(ref, opts);
    };
    host.runtime.snapshotTokenOf = async () => "instance-token";
    const record = await createStarted(service);
    tokens.length = 0;
    await service.readDataArchive(record.id);
    expect(tokens).toEqual(["instance-token"]);
  });

  test("readData falls back to the mapped token when the instance reports none", async () => {
    const { service, host } = makeService();
    const tokens: Array<string | undefined> = [];
    const originalData = host.data.bind(host);
    host.data = async (ref, opts) => {
      tokens.push(opts?.snapshotToken);
      return originalData(ref, opts);
    };
    host.runtime.snapshotTokenOf = async () => undefined;
    const record = await createStarted(service);
    tokens.length = 0;
    await service.readDataArchive(record.id);
    expect(tokens).toEqual(["t".repeat(24)]);
  });
});

describe("readData instance detection and temp cleanup", () => {
  function skipRetryDelay(service: DefaultBrowserService): void {
    (
      service as unknown as {
        dataReadinessWait: (ms: number) => Promise<void>;
      }
    ).dataReadinessWait = async () => {};
  }

  test("retries transient readAll failures while a temporary instance boots", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: true });
    skipRetryDelay(service);
    const record = await service.create({
      displayName: "retry-01",
      timezone: "UTC",
      language: "en",
    });
    const ref = `fp-${record.id}`;
    let starts = 0;
    const originalStart = host.runtime.start.bind(host.runtime);
    host.runtime.start = async (spec) => {
      starts += 1;
      return originalStart(spec);
    };
    const stops: string[] = [];
    const originalStop = host.runtime.stop.bind(host.runtime);
    host.runtime.stop = async (target) => {
      stops.push(target);
      return originalStop(target);
    };
    let reads = 0;
    const originalData = host.data.bind(host);
    host.data = async (target, opts) => {
      const data = await originalData(target, opts);
      return {
        ...data,
        readAll: async () => {
          reads += 1;
          if (reads <= 2) throw new TypeError("fetch failed");
          return data.readAll();
        },
      };
    };
    const archive = await service.readDataArchive(record.id);
    expect(archive.byteLength).toBeGreaterThan(0);
    expect(reads).toBe(3);
    expect(starts).toBe(1);
    expect(stops).toEqual([ref]);
    // The cycle created the instance: it is removed, not left stopped.
    expect(await host.runtime.inspect(ref)).toBeNull();
  });

  test("does not retry non-transient readAll errors and still stops", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: true });
    skipRetryDelay(service);
    const record = await service.create({
      displayName: "retry-401",
      timezone: "UTC",
      language: "en",
    });
    const ref = `fp-${record.id}`;
    const stops: string[] = [];
    const originalStop = host.runtime.stop.bind(host.runtime);
    host.runtime.stop = async (target) => {
      stops.push(target);
      return originalStop(target);
    };
    let reads = 0;
    const originalData = host.data.bind(host);
    host.data = async (target, opts) => {
      const data = await originalData(target, opts);
      return {
        ...data,
        readAll: async () => {
          reads += 1;
          throw Object.assign(new Error("unauthorized"), { status: 401 });
        },
      };
    };
    await expect(service.readDataArchive(record.id)).rejects.toThrow("unauthorized");
    expect(reads).toBe(1);
    expect(stops).toEqual([ref]);
    expect(await host.runtime.inspect(ref)).toBeNull();
  });

  test("reads from a running instance with a non-fp ref instead of starting another", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: true });
    const record = await service.create({
      displayName: "cloud-01",
      timezone: "UTC",
      language: "en",
    });
    const cloudRef = `user-1/${record.id}`;
    const labels = { "veltab.managed-by": "veltab", "veltab.profile": record.id };
    host.runtime.instances.set(cloudRef, {
      spec: { ref: cloudRef, image: "cloud-image", env: {}, labels },
      state: {
        ref: cloudRef,
        image: "cloud-image",
        running: true,
        startedAt: new Date().toISOString(),
        labels,
      },
    });
    let starts = 0;
    const originalStart = host.runtime.start.bind(host.runtime);
    host.runtime.start = async (spec) => {
      starts += 1;
      return originalStart(spec);
    };
    const dataRefs: string[] = [];
    const originalData = host.data.bind(host);
    host.data = async (ref, opts) => {
      dataRefs.push(ref);
      return originalData(ref, opts);
    };
    (
      service as unknown as {
        dataAccess: (record: ProfileRecord, token?: string) => Promise<ProfileData>;
      }
    ).dataAccess = (_record, token) => host.data(cloudRef, { snapshotToken: token });
    const archive = await service.readDataArchive(record.id);
    expect(archive.byteLength).toBeGreaterThan(0);
    expect(starts).toBe(0);
    expect(dataRefs).toEqual([cloudRef]);
    expect(host.runtime.instances.has(`fp-${record.id}`)).toBe(false);
  });

  test("removes the temporary instance when readAll throws", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: true });
    const record = await service.create({
      displayName: "temp-01",
      timezone: "UTC",
      language: "en",
    });
    const ref = `fp-${record.id}`;
    const stops: string[] = [];
    const originalStop = host.runtime.stop.bind(host.runtime);
    host.runtime.stop = async (target) => {
      stops.push(target);
      return originalStop(target);
    };
    const originalData = host.data.bind(host);
    host.data = async (target, opts) => {
      const data = await originalData(target, opts);
      return {
        ...data,
        readAll: async () => {
          throw new Error("readAll failed");
        },
      };
    };
    await expect(service.readDataArchive(record.id)).rejects.toThrow("readAll failed");
    expect(stops).toEqual([ref]);
    expect(await host.runtime.inspect(ref)).toBeNull();
  });

  test("stageDataArchive removes the temporary instance when restore throws", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: true });
    const record = await service.create({
      displayName: "stage-01",
      timezone: "UTC",
      language: "en",
    });
    const ref = `fp-${record.id}`;
    const stops: string[] = [];
    const originalStop = host.runtime.stop.bind(host.runtime);
    host.runtime.stop = async (target) => {
      stops.push(target);
      return originalStop(target);
    };
    const originalData = host.data.bind(host);
    host.data = async (target, opts) => {
      const data = await originalData(target, opts);
      return {
        ...data,
        restore: async () => {
          throw new Error("restore failed");
        },
      };
    };
    await expect(service.restoreDataArchive(record.id, new Uint8Array([1, 2, 3]))).rejects.toThrow(
      "restore failed",
    );
    expect(stops).toEqual([ref]);
    expect(await host.runtime.inspect(ref)).toBeNull();
  });

  test("keeps a pre-existing stopped instance after a data read", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: true });
    skipRetryDelay(service);
    const record = await createStarted(service);
    const ref = `fp-${record.id}`;
    await service.stop(record.id);
    expect((await host.runtime.inspect(ref))?.running).toBe(false);
    const removes: string[] = [];
    const originalRemove = host.runtime.remove.bind(host.runtime);
    host.runtime.remove = async (target, opts) => {
      removes.push(target);
      return originalRemove(target, opts);
    };
    const archive = await service.readDataArchive(record.id);
    expect(archive.byteLength).toBeGreaterThan(0);
    // The instance is the profile's own: stopped again, never removed.
    expect(removes).toEqual([]);
    expect((await host.runtime.inspect(ref))?.running).toBe(false);
  });

  test("restoreDataArchive removes the staging instance it created, data survives", async () => {
    const { service, host } = makeService({ dataPersistsWhenStopped: true });
    skipRetryDelay(service);
    const source = await createStarted(service);
    const archive = await service.readDataArchive(source.id);
    const target = await service.create({
      displayName: "stage-target",
      timezone: "UTC",
      language: "en",
    });
    const ref = `fp-${target.id}`;
    expect(await host.runtime.inspect(ref)).toBeNull();
    await service.restoreDataArchive(target.id, archive);
    expect(await host.runtime.inspect(ref)).toBeNull();
    const roundTripped = await service.readDataArchive(target.id);
    expect(roundTripped).toEqual(archive);
  });
});

describe("snapshots", () => {
  test("create lists restore deletes, cap prunes oldest with audit", async () => {
    const { service, auditEntries } = makeService();
    const record = await createStarted(service);
    for (let i = 0; i < 11; i++) {
      await service.createSnapshot(record.id, `snap-${String(i).padStart(2, "0")}`);
    }
    const snapshots = await service.listSnapshots(record.id);
    expect(snapshots.length).toBe(10);
    // snap-00 was pruned as the oldest; snap-01..snap-10 remain.
    expect(snapshots[0]!.name).toContain("snap-01-");
    expect(snapshots[9]!.name).toContain("snap-10");
    const prunes = auditEntries.filter((entry) => entry.action === "snapshot_prune");
    expect(prunes.length).toBe(1);
    // Restore rolls data back (stop/start cycle on the fake host).
    await service.restoreSnapshot(record.id, snapshots[0]!.name);
    await service.deleteSnapshot(record.id, snapshots[0]!.name);
    expect((await service.listSnapshots(record.id)).length).toBe(9);
  });
});

describe("clone and backup", () => {
  test("clone copies data and regenerates the seed", async () => {
    const { service } = makeService();
    const source = await createStarted(service);
    const clone = await service.clone(source.id, "shop-02");
    expect(clone.seed).not.toBe(source.seed);
    expect(clone.displayName).toBe("shop-02");
    expect(clone.id).not.toBe(source.id);
  });

  test("backup/restore round-trips profiles and data", async () => {
    const { service } = makeService();
    await createStarted(service, { displayName: "a" });
    await createStarted(service, { displayName: "b" });
    const archive = await service.backup();
    const { service: service2 } = makeService();
    const result = await service2.restore(archive, { overwrite: false });
    expect(result.restored.sort()).toEqual(["a", "b"]);
    expect((await service2.list()).length).toBe(2);
    // Restore again without overwrite skips both.
    const second = await service2.restore(archive, { overwrite: false });
    expect(second.skipped.sort()).toEqual(["a", "b"]);
  });
});

describe("extensions", () => {
  test("install derives the name from the manifest and stages the zip", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service);
    const zip = zipSync({
      "manifest.json": strToU8(JSON.stringify({ name: "My Ext!" })),
      "ext/icon.png": new Uint8Array([1, 2, 3]),
    });
    const name = await service.installExtension(record.id, zip);
    expect(name).toBe("my-ext");
    expect(await service.listExtensions(record.id)).toEqual(["my-ext"]);
    const staged = await host.blobs.get(`profiles/${record.id}/extensions/my-ext.zip`);
    expect(staged).not.toBeNull();
    await service.removeExtension(record.id, name);
    expect(await service.listExtensions(record.id)).toEqual([]);
  });

  test("rejects zips without a manifest", async () => {
    const { service } = makeService();
    const record = await createStarted(service);
    const zip = zipSync({ "readme.txt": strToU8("no manifest here") });
    await expect(service.installExtension(record.id, zip)).rejects.toThrow("manifest.json");
  });
});

describe("lease ops", () => {
  test("acquire/heartbeat/release with holder rules", async () => {
    const { service } = makeService();
    const record = await createStarted(service);
    const first = service.lease.acquire(record.id, "user-a", false);
    expect(first.acquired).toBe(true);
    const refused = service.lease.acquire(record.id, "user-b", false);
    expect(refused.acquired).toBe(false);
    expect(refused.holder).toBe("user-a");
    const forced = service.lease.acquire(record.id, "user-b", true);
    expect(forced.acquired).toBe(true);
    const snap = service.lease.snapshot(record.id);
    expect(snap.controller).toBe("human");
    expect(snap.holder).toBe("user-b");
    service.lease.release(record.id, "user-b", false);
    expect(service.lease.snapshot(record.id).controller).toBe("idle");
  });
});

describe("BrowserService domain events", () => {
  test("create, start, stop, remove publish upsert/remove events", async () => {
    const host = createFakeHost();
    const { log } = makeAudit();
    const published: { type: string; profileId: string }[] = [];
    const service = new DefaultBrowserService({
      host,
      repo: new MemRepo(),
      geo: fakeGeo,
      audit: log,
      clock: makeClock(),
      defaultEngine: "chromium",
      defaultIdleStopMinutes: 30,
      events: {
        publish: (event) => {
          published.push(event);
        },
        subscribe: () => () => {},
      },
    });
    const record = await service.create({
      displayName: "events-1",
      timezone: "UTC",
      language: "en",
    });
    await service.start(record.id);
    await service.stop(record.id);
    await service.remove(record.id, { deleteData: true });
    expect(published).toEqual([
      { type: "profile-upserted", profileId: record.id },
      { type: "profile-upserted", profileId: record.id },
      { type: "profile-upserted", profileId: record.id },
      { type: "profile-removed", profileId: record.id },
    ]);
  });
});

// ----------------------------------------------------------------

describe("guest env derivation", () => {
  function startedSpecEnv(
    host: ReturnType<typeof createFakeHost>,
    record: ProfileRecord,
  ): Record<string, string> {
    const started = host.runtime.instances.get(`fp-${record.id}`);
    expect(started).toBeDefined();
    return started!.spec.env;
  }

  test("start passes the record kasmPassword as VNC_PASSWORD (chromium)", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service);
    expect(record.kasmPassword).not.toBe("");
    const env = startedSpecEnv(host, record);
    // Without this the entrypoint generates its own random Kasm
    // password and the gateway takeover proxy can never authenticate.
    expect(env["VNC_PASSWORD"]).toBe(record.kasmPassword);
  });

  test("start passes the record kasmPassword as VNC_PASSWORD (firefox)", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service, { engine: "firefox" });
    const env = startedSpecEnv(host, record);
    expect(env["VNC_PASSWORD"]).toBe(record.kasmPassword);
  });

  test("screen override reaches the guest env in WxHx24 form", async () => {
    const { service, host } = makeService();
    // Seed 2 derives 1440x900x24, so the override is observable.
    const record = await createStarted(service, {
      seed: 2,
      screen: "1920x1080",
    });
    expect(record.screenOverride).toBe("1920x1080");
    const env = startedSpecEnv(host, record);
    expect(env["SCREEN"]).toBe("1920x1080x24");
  });

  test("without an override the guest screen stays seed-derived", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service, { seed: 1 });
    const env = startedSpecEnv(host, record);
    expect(env["SCREEN"]).toBe("1920x1080x24");
  });

  test("chromium start passes the GPU persona strings and caps", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service, { seed: 7 });
    const env = startedSpecEnv(host, record);
    const persona = gpuPersonaFor(record.seed, "windows");
    expect(env["GPU_VENDOR"]).toBe(persona.vendor);
    expect(env["GPU_RENDERER"]).toBe(persona.renderer);
    // The caps travel as one JSON object so the guest replays the
    // exact ceiling pinned beside the strings.
    expect(JSON.parse(env["GPU_CAPS"]!)).toEqual(persona.caps);
  });

  test("firefox start carries no GPU persona env", async () => {
    const { service, host } = makeService();
    const record = await createStarted(service, { engine: "firefox" });
    const env = startedSpecEnv(host, record);
    expect(env["GPU_VENDOR"]).toBeUndefined();
    expect(env["GPU_CAPS"]).toBeUndefined();
  });
});
