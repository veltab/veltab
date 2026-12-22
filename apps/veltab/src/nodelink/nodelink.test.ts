import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BrowserService,
  ProfileRecord,
  ProfileRepo,
} from "@veltab/browser";
import {
  FakeBlobStore,
  type BrowserHost,
  type Instance,
  type InstanceSpec,
  type ProfileData,
  type Runtime,
} from "@veltab/host";
import { JsonlAuditLog } from "../local/audit";
import { JsonProfileStore } from "../local/store";
import { NodeLinkClient } from "./client";
import { EventStore } from "./events";
import { CommandExecutor, toProfileRecord } from "./executor";
import {
  loadOrCreateNodeKey,
  loadRegistration,
  saveRegistration,
  type NodeIdentity,
} from "./identity";
import { buildFrame } from "./signing";
import { FakeHub } from "./testing/fake-hub";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
  intervalMs = 20,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(intervalMs);
  }
  throw new Error("waitFor timed out");
}

function makeRecord(
  id: string,
  overrides: Partial<import("@veltab/contract").NodeLinkProfileRecord> = {},
): import("@veltab/contract").NodeLinkProfileRecord {
  return {
    id,
    displayName: `Profile ${id}`,
    seed: 123456,
    timezone: "UTC",
    language: "en-US",
    proxyUri: null,
    engine: "chromium",
    platform: "linux",
    screenOverride: null,
    extensions: [],
    kasmPassword: "kasm-secret",
    tags: ["tag-1"],
    startUrl: null,
    cameraPassthrough: false,
    idleStopMinutes: null,
    autoSnapshotHours: null,
    pinned: false,
    resident: false,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

class FakeRuntime implements Runtime {
  readonly caps = { dataPersistsWhenStopped: true, rawTcp: true };
  readonly instances = new Map<string, Instance>();
  readonly removed: string[] = [];
  readonly removeCalls: Array<{ ref: string; opts?: { withData?: boolean } }> = [];
  readonly started: InstanceSpec[] = [];

  constructor(presets: Instance[] = []) {
    for (const instance of presets) this.instances.set(instance.ref, instance);
  }

  runningCount(): number {
    return [...this.instances.values()].filter((instance) => instance.running).length;
  }

  async start(spec: InstanceSpec): Promise<Instance> {
    this.started.push(spec);
    const instance: Instance = {
      ref: spec.ref,
      image: spec.image,
      running: true,
      startedAt: new Date().toISOString(),
      labels: { ...spec.labels },
    };
    this.instances.set(spec.ref, instance);
    return { ...instance, labels: { ...instance.labels } };
  }

  async stop(ref: string): Promise<void> {
    const instance = this.instances.get(ref);
    if (instance) instance.running = false;
  }

  async inspect(ref: string): Promise<Instance | null> {
    const instance = this.instances.get(ref);
    return instance ? { ...instance, labels: { ...instance.labels } } : null;
  }

  async remove(ref: string, opts?: { withData?: boolean }): Promise<void> {
    this.removed.push(ref);
    this.removeCalls.push({ ref, opts });
    this.instances.delete(ref);
  }

  async list(selector?: { labels?: Record<string, string> }): Promise<Instance[]> {
    let values = [...this.instances.values()];
    if (selector?.labels) {
      const labels = selector.labels;
      values = values.filter((instance) =>
        Object.entries(labels).every(([key, value]) => instance.labels[key] === value),
      );
    }
    return values.map((instance) => ({
      ...instance,
      labels: { ...instance.labels },
    }));
  }

  async connect(): Promise<never> {
    throw new Error("connect is not used in nodelink tests");
  }
}

class FakeProfileData implements ProfileData {
  fixedBytes: Uint8Array;
  restoredBytes: Uint8Array | null = null;
  uploaded: { name: string; data: Uint8Array } | null = null;
  readError: Error | null = null;

  constructor(bytes: Uint8Array) {
    this.fixedBytes = bytes;
  }

  async readAll(): Promise<Uint8Array> {
    if (this.readError) throw this.readError;
    return new Uint8Array(this.fixedBytes);
  }

  async restore(data: Uint8Array): Promise<void> {
    this.restoredBytes = new Uint8Array(data);
  }

  async skipRestore(): Promise<void> {}

  async listExtensions() {
    return [];
  }

  async installExtension(): Promise<void> {}

  async removeExtension(): Promise<void> {}

  async listDownloads() {
    return [{ filename: "file.txt", sizeBytes: 4 }];
  }

  async download(filename: string) {
    return { filename, contentBase64: Buffer.from("data").toString("base64") };
  }

  async upload(name: string, data: Uint8Array): Promise<void> {
    this.uploaded = { name, data: new Uint8Array(data) };
  }

  async diskUsage() {
    return { totalMb: 5, cacheMb: 1 };
  }

  async cleanCache() {
    return { ok: true, freedBytes: 128 };
  }

  async logs(): Promise<string> {
    return "log tail";
  }
}

function notFoundError(): Error {
  return Object.assign(new Error("profile not found"), {
    status: "NOT_FOUND",
    wireStatus: "NOT_FOUND",
  });
}

class FakeService {
  readonly calls: string[] = [];
  readonly running = new Set<string>();

  constructor(
    private readonly repo: ProfileRepo,
    private readonly profileData: FakeProfileData,
  ) {}

  async update(id: string, patch: Partial<ProfileRecord>): Promise<ProfileRecord> {
    const record = await this.repo.get(id);
    if (!record) throw notFoundError();
    Object.assign(record, patch);
    record.updatedAt = new Date().toISOString();
    await this.repo.update(record);
    this.calls.push(`update:${id}`);
    return record;
  }

  async remove(id: string, opts?: { deleteData?: boolean }): Promise<void> {
    const record = await this.repo.get(id);
    if (!record) throw notFoundError();
    this.calls.push(`remove:${id}:${opts?.deleteData ?? true}`);
    this.running.delete(id);
    await this.repo.remove(id);
  }

  async start(id: string): Promise<void> {
    const record = await this.repo.get(id);
    if (!record) throw notFoundError();
    this.calls.push(`start:${id}`);
    this.running.add(id);
  }

  async stop(id: string): Promise<void> {
    this.calls.push(`stop:${id}`);
    this.running.delete(id);
  }

  async status(id: string) {
    const record = await this.repo.get(id);
    if (!record) {
      return {
        record: null as unknown as ProfileRecord,
        exists: false,
        running: false,
        ready: false,
        lease: {} as never,
      };
    }
    return {
      record,
      exists: true,
      running: this.running.has(id),
      ready: false,
      lease: {} as never,
    };
  }

  async clone(id: string, name: string): Promise<ProfileRecord> {
    const source = await this.repo.get(id);
    if (!source) throw notFoundError();
    this.calls.push(`clone:${id}:${name}`);
    const now = new Date().toISOString();
    const clone: ProfileRecord = {
      ...source,
      id: "actual-clone-id",
      displayName: name,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.add(clone);
    return clone;
  }

  async listSnapshots() {
    return [];
  }

  async createSnapshot(id: string, label: string): Promise<string> {
    this.calls.push(`snapshot:${id}:${label}`);
    return `tick-${id}.tar`;
  }

  async readDataArchive(id: string): Promise<Uint8Array> {
    this.calls.push(`readDataArchive:${id}`);
    return this.profileData.readAll();
  }

  async restoreDataArchive(id: string, archive: Uint8Array): Promise<void> {
    this.calls.push(`restoreDataArchive:${id}:${archive.byteLength}`);
    await this.profileData.restore(archive);
  }

  async dataAccessFor(id: string): Promise<ProfileData> {
    await this.requireProfile(id);
    this.calls.push(`dataAccessFor:${id}`);
    return this.profileData;
  }

  noteSnapshotToken(id: string, token: string): void {
    this.calls.push(`noteSnapshotToken:${id}:${token}`);
  }

  forgetSnapshotToken(id: string): void {
    this.calls.push(`forgetSnapshotToken:${id}`);
  }

  private async requireProfile(id: string): Promise<void> {
    if (!(await this.repo.get(id))) throw notFoundError();
  }

  async deleteSnapshot(id: string, name: string): Promise<void> {
    this.calls.push(`deleteSnapshot:${id}:${name}`);
  }

  async listExtensions(id: string): Promise<string[]> {
    const record = await this.repo.get(id);
    return record?.extensions ?? [];
  }

  async installExtension(id: string, data: Uint8Array): Promise<string> {
    this.calls.push(`installExtension:${id}:${data.byteLength}`);
    return "installed-ext";
  }

  async removeExtension(id: string, name: string): Promise<void> {
    this.calls.push(`removeExtension:${id}:${name}`);
  }

  async diskUsage() {
    return { totalMb: 12, cacheMb: 4 };
  }

  async cleanCache() {
    return { ok: true, freedBytes: 64 };
  }

  async logs(): Promise<string> {
    return "browser log";
  }
}

interface HarnessOptions {
  hubHeartbeatSeconds?: number;
  assignments?: import("@veltab/contract").NodeLinkOwnershipAssignment[];
  autoAck?: boolean;
  capacityProfiles?: number;
  presetInstances?: Instance[];
  fixedBytes?: Uint8Array;
  backoffBaseMs?: number;
}

interface Harness {
  dataDir: string;
  hub: FakeHub;
  runtime: FakeRuntime;
  repo: JsonProfileStore;
  profileData: FakeProfileData;
  service: FakeService;
  jsonlAudit: JsonlAuditLog;
  identity: NodeIdentity;
  events: EventStore;
  client: NodeLinkClient;
  buildClient(): NodeLinkClient;
  cleanup(): Promise<void>;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const dataDir = mkdtempSync(join(tmpdir(), "veltab-nodelink-"));
  const hub = new FakeHub({ heartbeatSeconds: options.hubHeartbeatSeconds ?? 30 });
  hub.assignments = options.assignments ?? [];
  hub.autoAck = options.autoAck ?? true;
  const runtime = new FakeRuntime(options.presetInstances ?? []);
  const repo = new JsonProfileStore(dataDir);
  const profileData = new FakeProfileData(
    options.fixedBytes ?? new Uint8Array(Buffer.from("fixed-profile-data")),
  );
  const host = {
    runtime,
    data: async () => profileData,
    blobs: {},
  } as unknown as BrowserHost;
  const service = new FakeService(repo, profileData);
  const jsonlAudit = new JsonlAuditLog(dataDir, () => new Date().toISOString());
  const audit = {
    record: (entry: { actor: string; action: string; detail?: string | null }) =>
      jsonlAudit.record({
        at: new Date().toISOString(),
        actor: entry.actor,
        action: entry.action,
        detail: entry.detail ?? null,
      }),
  };
  const identity = loadOrCreateNodeKey(dataDir);
  const capacityProfiles = options.capacityProfiles ?? 2;
  const config = {
    registrationToken: "vtr_test",
    nodeName: "node-test",
    apiBase: hub.url,
    capacityProfiles,
  };
  const buildClient = (): NodeLinkClient => {
    let client: NodeLinkClient | null = null;
    const events = new EventStore(dataDir);
    const executor = new CommandExecutor({
      service: service as unknown as BrowserService,
      repo,
      host,
      audit,
      events: { emit: (type, payload) => client?.emitEvent(type, payload) },
      epochs: events,
      fetchImpl: fetch,
      nowIso: () => new Date().toISOString(),
      agentVersion: "2.0.0",
      onPlatformKeyRotation: (publicKey, keyId) =>
        client?.applyPlatformKeyRotation(publicKey, keyId),
    });
    const helloFacts = async () => {
      const running = runtime.runningCount();
      return {
        agentVersion: "2.0.0",
        protocolVersion: 1,
        engines: [{ id: "chromium" as const, version: "latest", available: true }],
        arch: "amd64" as const,
        os: "linux",
        capacity: {
          maxProfiles: capacityProfiles,
          running,
          freeSlots: Math.max(0, capacityProfiles - running),
        },
        caps: { dataPersistsWhenStopped: true, rawTcp: true },
        imagesPresent: ["ghcr.io/veltab/veltab-browser:chromium-latest"],
      };
    };
    const runningSet = async () =>
      (await runtime.list()).filter((instance) => instance.running).map((instance) => ({
        profileId:
          instance.labels["veltab.profile"] ??
          (instance.ref.startsWith("fp-") ? instance.ref.slice(3) : instance.ref),
        since: instance.startedAt ?? new Date().toISOString(),
      }));
    const freeSlots = async () =>
      Math.max(0, capacityProfiles - runtime.runningCount());
    client = new NodeLinkClient({
      config,
      dataDir,
      agentVersion: "2.0.0",
      identity,
      helloFacts,
      runningSet,
      freeSlots,
      executor,
      events,
      audit,
      backoffBaseMs: options.backoffBaseMs ?? 50,
    });
    return client;
  };

  const client = buildClient();
  const events = (client as unknown as { eventStore: EventStore }).eventStore;

  return {
    dataDir,
    hub,
    runtime,
    repo,
    profileData,
    service,
    jsonlAudit,
    identity,
    events,
    client,
    buildClient,
    cleanup: async () => {
      await client.stop();
      hub.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

describe("registration state compatibility", () => {
  test("legacy cloud-node.json with tunnelToken loads and drops the field on save", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "veltab-legacy-registration-"));
    try {
      writeFileSync(
        join(dataDir, "cloud-node.json"),
        JSON.stringify({
          nodeId: "node-legacy-1",
          hostname: "n-node-legacy-1.veltab.app",
          tunnelToken: "legacy-tunnel-token",
          platformPublicKey: "platform-key",
          platformKeyId: "plat-1",
          protocolVersion: 1,
          minProtocolVersion: 1,
          heartbeatIntervalSeconds: 30,
        }),
        { mode: 0o600 },
      );
      const loaded = loadRegistration(dataDir);
      expect(loaded?.nodeId).toBe("node-legacy-1");
      expect(loaded?.hostname).toBe("n-node-legacy-1.veltab.app");
      expect(loaded !== null && "tunnelToken" in loaded).toBe(false);
      saveRegistration(dataDir, loaded!);
      const persisted = readFileSync(join(dataDir, "cloud-node.json"), "utf8");
      expect(persisted).not.toContain("tunnelToken");
      expect(persisted).not.toContain("legacy-tunnel-token");
      expect(loadRegistration(dataDir)?.nodeId).toBe("node-legacy-1");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("NodeLinkClient + CommandExecutor", () => {
  test("registration persists state and reuses the node key", async () => {
    const h = createHarness();
    let second: NodeLinkClient | null = null;
    try {
      await h.client.start();
      await waitFor(
        () => h.hub.registerCount === 1 && h.hub.helloCount >= 1 && h.client.connected,
      );
      const registration = loadRegistration(h.dataDir);
      expect(registration?.nodeId).toBe("node-test-1");
      expect(statSync(join(h.dataDir, "cloud-node.json")).mode & 0o777).toBe(0o600);
      expect(statSync(join(h.dataDir, "cloud-node-key")).mode & 0o777).toBe(0o600);
      const originalKey = new Uint8Array(h.identity.publicKeyRaw);
      await h.client.stop();

      const identity2 = loadOrCreateNodeKey(h.dataDir);
      expect(Buffer.from(identity2.publicKeyRaw).equals(Buffer.from(originalKey))).toBe(
        true,
      );
      second = h.buildClient();
      await second.start();
      await waitFor(() => h.hub.helloCount >= 2 && second!.connected);
      expect(h.hub.registerCount).toBe(1);
    } finally {
      if (second) await second.stop();
      await h.cleanup();
    }
  });

  test("heartbeat reports running profiles, runningCount, and freeSlots", async () => {
    const h = createHarness({
      hubHeartbeatSeconds: 1,
      capacityProfiles: 2,
      assignments: [{ profileId: "run1", ownershipEpoch: 1, state: "running" }],
      presetInstances: [
        {
          ref: "fp-run1",
          image: "img:chromium",
          running: true,
          startedAt: new Date().toISOString(),
          labels: { "veltab.managed-by": "veltab", "veltab.profile": "run1" },
        },
      ],
    });
    try {
      await h.client.start();
      await waitFor(() => h.hub.heartbeats.length >= 1, 4_000);
      const heartbeat = h.hub.heartbeats[h.hub.heartbeats.length - 1]!;
      expect(heartbeat.running.map((entry) => entry.profileId)).toContain("run1");
      expect(heartbeat.runningCount).toBe(1);
      expect(heartbeat.freeSlots).toBe(1);
    } finally {
      await h.cleanup();
    }
  });

  test("command round trip covers profiles and instances", async () => {
    const h = createHarness();
    try {
      await h.client.start();
      await waitFor(() => h.client.connected);
      const record = makeRecord("p1");

      const created = await h.hub.sendCommand("profile.create", { profile: record });
      expect(created.ok).toBe(true);
      if (created.ok) {
        expect((created.result as { profile: { id: string } }).profile.id).toBe("p1");
      }
      const stored = await h.repo.get("p1");
      expect(stored).not.toBeNull();
      expect(stored?.updatedAt).toBe(record.createdAt);

      const started = await h.hub.sendCommand("profile.start", {
        profileId: "p1",
        ownershipEpoch: 1,
        startUrl: null,
      });
      expect(started.ok).toBe(true);
      if (started.ok) {
        expect((started.result as { state: string }).state).toBe("running");
      }
      expect(h.service.calls).toContain("start:p1");

      const stopped = await h.hub.sendCommand("profile.stop", { profileId: "p1" });
      expect(stopped.ok).toBe(true);
      if (stopped.ok) {
        expect((stopped.result as { state: string }).state).toBe("stopped");
      }
      expect(h.service.calls).toContain("stop:p1");

      const instanceStart = await h.hub.sendCommand("instance.start", {
        spec: {
          ref: "fp-p1",
          image: "img:chromium",
          env: {},
          labels: { "veltab.managed-by": "veltab", "veltab.profile": "p1" },
        },
        guest: {
          seed: 123,
          engine: "chromium",
          timezone: "UTC",
          language: "en-US",
          screen: "1920x1080x24",
          platform: "linux",
        },
        ownershipEpoch: 2,
      });
      expect(instanceStart.ok).toBe(true);
      if (instanceStart.ok) {
        expect((instanceStart.result as { ref: string }).ref).toBe("fp-p1");
      }
      const startedSpec = h.runtime.started.at(-1)!;
      const mintedToken = startedSpec.env["SNAPSHOT_TOKEN"];
      expect(typeof mintedToken).toBe("string");
      expect(mintedToken!.length).toBeGreaterThan(0);
      expect(h.service.calls).toContain(`noteSnapshotToken:p1:${mintedToken}`);

      const inspected = await h.hub.sendCommand("instance.inspect", { ref: "fp-p1" });
      expect(inspected.ok).toBe(true);
      if (inspected.ok) {
        const instance = inspected.result as { ref: string; running: boolean };
        expect(instance.ref).toBe("fp-p1");
        expect(instance.running).toBe(true);
      }

      const instanceStop = await h.hub.sendCommand("instance.stop", { ref: "fp-p1" });
      expect(instanceStop.ok).toBe(true);
      expect(h.service.calls).toContain("forgetSnapshotToken:p1");
    } finally {
      await h.cleanup();
    }
  });

  test("instance.start forwards a guest-provided snapshot token and notes it", async () => {
    const h = createHarness();
    try {
      await h.repo.add(toProfileRecord(makeRecord("p2")));
      await h.client.start();
      await waitFor(() => h.client.connected);
      const result = await h.hub.sendCommand("instance.start", {
        spec: {
          ref: "fp-p2",
          image: "img:chromium",
          env: {},
          labels: { "veltab.managed-by": "veltab", "veltab.profile": "p2" },
        },
        guest: {
          seed: 456,
          engine: "chromium",
          timezone: "UTC",
          language: "en-US",
          screen: "1920x1080x24",
          platform: "linux",
          snapshotToken: "cloud-supplied-token",
        },
        ownershipEpoch: 1,
      });
      expect(result.ok).toBe(true);
      const startedSpec = h.runtime.started.at(-1)!;
      expect(startedSpec.env["SNAPSHOT_TOKEN"]).toBe("cloud-supplied-token");
      expect(h.service.calls).toContain("noteSnapshotToken:p2:cloud-supplied-token");
    } finally {
      await h.cleanup();
    }
  });

  test("snapshot.create uploads to the presigned URL and emits snapshot.done", async () => {
    const bytes = new Uint8Array(Buffer.from("snapshot-tar-bytes-payload"));
    const h = createHarness({ fixedBytes: bytes });
    try {
      await h.repo.add(toProfileRecord(makeRecord("p4")));
      await h.client.start();
      await waitFor(() => h.client.connected);
      const expectedSha = createHash("sha256").update(bytes).digest("hex");
      const result = await h.hub.sendCommand("snapshot.create", {
        profileId: "p4",
        label: "snap-label",
        ownershipEpoch: 1,
        upload: {
          url: `${h.hub.url}/blobs/snap4`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const snapshot = result.result as {
          name: string;
          sizeBytes: number;
          sha256: string;
          createdAt: string;
        };
        expect(snapshot.name).toBe("snap-label");
        expect(snapshot.sizeBytes).toBe(bytes.byteLength);
        expect(snapshot.sha256).toBe(expectedSha);
        expect(typeof snapshot.createdAt).toBe("string");
      }
      expect(h.service.calls).toContain("readDataArchive:p4");
      expect(h.service.calls).not.toContain("dataAccessFor:p4");
      const uploaded = h.hub.blobs.get("snap4");
      expect(uploaded).toBeDefined();
      expect(Buffer.from(uploaded!).equals(Buffer.from(bytes))).toBe(true);
      await waitFor(() => h.hub.eventsOfType("snapshot.done").length >= 1);
      const done = h.hub.eventsOfType("snapshot.done")[0]!;
      expect(done.profileId).toBe("p4");
      expect(done.name).toBe("snap-label");
      expect(done.sizeBytes).toBe(bytes.byteLength);
      expect(done.sha256).toBe(expectedSha);
      expect(done.ownershipEpoch).toBe(1);
    } finally {
      await h.cleanup();
    }
  });

  test("failed command audit detail records redacted error message", async () => {
    const h = createHarness();
    try {
      await h.repo.add(toProfileRecord(makeRecord("p6")));
      await h.client.start();
      await waitFor(() => h.client.connected);
      h.profileData.readError = new Error(
        "sidecar GET https://storage.example.com/snapshots/snap-1?X-Amz-Signature=super-secret-signature&X-Amz-Expires=900: 401 unauthorized " +
          "x".repeat(400),
      );
      const result = await h.hub.sendCommand("snapshot.create", {
        profileId: "p6",
        label: "snap-label",
        ownershipEpoch: 1,
        upload: {
          url: `${h.hub.url}/blobs/snap6`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.reason).toBe("NODELINK_INTERNAL");
      }
      const rows = await h.jsonlAudit.recent(20);
      const row = rows.find((entry) => entry.action === "nodelink.snapshot.create");
      expect(row).toBeDefined();
      const detail = JSON.parse(row!.detail!) as {
        result: string;
        message?: string;
      };
      expect(detail.result).toBe("NODELINK_INTERNAL");
      expect(typeof detail.message).toBe("string");
      expect(detail.message!).toContain(
        "https://storage.example.com/snapshots/snap-1?…",
      );
      expect(detail.message!).not.toContain("super-secret-signature");
      expect(detail.message!.length).toBeLessThanOrEqual(300);
    } finally {
      await h.cleanup();
    }
  });

  test("stale ownership epoch is rejected", async () => {
    const h = createHarness();
    try {
      await h.client.start();
      await waitFor(() => h.client.connected);
      await h.hub.sendCommand("profile.create", { profile: makeRecord("p5") });
      const first = await h.hub.sendCommand("profile.start", {
        profileId: "p5",
        ownershipEpoch: 5,
      });
      expect(first.ok).toBe(true);
      const stale = await h.hub.sendCommand("profile.start", {
        profileId: "p5",
        ownershipEpoch: 3,
      });
      expect(stale.ok).toBe(false);
      if (!stale.ok) {
        expect(stale.error.reason).toBe("NODELINK_STALE_EPOCH");
      }
    } finally {
      await h.cleanup();
    }
  });

  test("reconcile destroys orphan instances and reports them", async () => {
    const h = createHarness({
      assignments: [],
      presetInstances: [
        {
          ref: "fp-orphan",
          image: "img:chromium",
          running: true,
          startedAt: new Date().toISOString(),
          labels: { "veltab.managed-by": "veltab", "veltab.profile": "orphan" },
        },
      ],
    });
    try {
      await h.repo.add(toProfileRecord(makeRecord("orphan")));
      await h.client.start();
      await waitFor(() => h.hub.eventsOfType("node.reconciled").length >= 1);
      const reconciled = h.hub.eventsOfType("node.reconciled")[0]!;
      expect(reconciled.orphansDestroyed).toContain("orphan");
      expect(h.runtime.instances.has("fp-orphan")).toBe(false);
      expect(h.runtime.removed).toContain("fp-orphan");
      expect(await h.repo.get("orphan")).toBeNull();
      const rows = await h.jsonlAudit.recent(20);
      expect(rows.some((row) => row.action === "nodelink.reconcile")).toBe(true);
    } finally {
      await h.cleanup();
    }
  });

  test("invalid platform signature is rejected and audited without a response", async () => {
    const h = createHarness();
    try {
      await h.client.start();
      await waitFor(() => h.client.connected);
      const before = h.hub.responsesReceived.length;
      const wrong = generateKeyPairSync("ed25519").privateKey;
      const badFrame = buildFrame(wrong, "profile.stop", { profileId: "p1" }, "bad-1");
      h.hub.sendRaw(badFrame);
      await delay(300);
      expect(h.hub.responsesReceived.length).toBe(before);
      expect(h.service.calls).not.toContain("stop:p1");
      const logPath = join(h.dataDir, "audit.log");
      expect(existsSync(logPath)).toBe(true);
      expect(readFileSync(logPath, "utf8")).toContain("nodelink.rejected");
    } finally {
      await h.cleanup();
    }
  });

  test("reconnect resends unacknowledged events with the same seq", async () => {
    const h = createHarness({ autoAck: false, backoffBaseMs: 50 });
    try {
      await h.repo.add(toProfileRecord(makeRecord("p8")));
      // The cloud's assignment table owns p8 (it is started by cloud
      // command below); without the assignment, hello reconcile
      // would reap the record as an orphan.
      h.hub.assignments = [
        { profileId: "p8", ownershipEpoch: 1, state: "running" },
      ];
      await h.client.start();
      await waitFor(() => h.client.connected);
      const started = await h.hub.sendCommand("profile.start", {
        profileId: "p8",
        ownershipEpoch: 1,
      });
      expect(started.ok).toBe(true);
      await waitFor(() => h.hub.eventsOfType("profile.stateChanged").length >= 1);
      const first = h.hub.eventsOfType("profile.stateChanged")[0]!;
      const seq = first.seq;
      expect(seq).toBeGreaterThan(0);

      h.hub.autoAck = true;
      h.hub.closeSockets();
      await waitFor(() => h.hub.helloCount >= 2, 4_000);
      await waitFor(
        () =>
          h.hub
            .eventsOfType("profile.stateChanged")
            .filter((event) => event.seq === seq).length >= 2,
        4_000,
      );
      const statePath = join(h.dataDir, "cloud-node-state.json");
      await waitFor(() => {
        try {
          const state = JSON.parse(readFileSync(statePath, "utf8")) as {
            pending?: unknown[];
          };
          return Array.isArray(state.pending) && state.pending.length === 0;
        } catch {
          return false;
        }
      }, 4_000);
    } finally {
      await h.cleanup();
    }
  });
});

describe("CommandExecutor.reconcile twin reaping", () => {
  const NOW = "2026-12-22T06:00:00.000Z";

  function makeReconcileExecutor(runtime: FakeRuntime) {
    const auditEntries: Array<{ actor: string; action: string; detail?: string | null }> = [];
    const host = {
      runtime,
      blobs: new FakeBlobStore(),
      data: async () => {
        throw new Error("data access is not used by reconcile");
      },
    } as unknown as BrowserHost;
    const executor = new CommandExecutor({
      service: {} as unknown as BrowserService,
      repo: {
        remove: async () => {},
        list: async () => [],
      } as unknown as ProfileRepo,
      host,
      audit: {
        record: async (entry) => {
          auditEntries.push(entry);
        },
      },
      events: { emit: () => {} },
      epochs: {
        isStale: () => false,
        getEpoch: () => undefined,
        noteEpoch: () => {},
      } as unknown as EventStore,
      nowIso: () => NOW,
      agentVersion: "test",
    });
    return { executor, auditEntries };
  }

  function seedInstance(
    runtime: FakeRuntime,
    ref: string,
    profileId: string,
    state: Partial<Instance>,
  ): void {
    const labels = { "veltab.managed-by": "veltab", "veltab.profile": profileId };
    runtime.instances.set(ref, {
      ref,
      image: "img",
      running: false,
      startedAt: null,
      finishedAt: null,
      labels,
      ...state,
    });
  }

  const ASSIGNMENTS = [
    { profileId: "prf_a", ownershipEpoch: 3, state: "running" as const },
  ];

  test("reaps a stale stopped fp- twin next to a running sibling, data kept", async () => {
    const runtime = new FakeRuntime();
    seedInstance(runtime, "user-1/prf_a", "prf_a", { running: true });
    seedInstance(runtime, "fp-prf_a", "prf_a", {
      running: false,
      finishedAt: "2026-12-22T05:30:00.000Z",
    });
    const { executor, auditEntries } = makeReconcileExecutor(runtime);
    const result = await executor.reconcile(ASSIGNMENTS);
    expect(result.twinsReaped).toEqual(["prf_a"]);
    expect(runtime.instances.has("fp-prf_a")).toBe(false);
    expect(runtime.instances.has("user-1/prf_a")).toBe(true);
    expect(runtime.removeCalls).toEqual([
      { ref: "fp-prf_a", opts: { withData: false } },
    ]);
    expect(
      auditEntries.some((entry) => (entry.detail ?? "").includes("twin-reaped")),
    ).toBe(true);
  });

  test("keeps a freshly stopped fp- twin inside the grace window", async () => {
    const runtime = new FakeRuntime();
    seedInstance(runtime, "user-1/prf_a", "prf_a", { running: true });
    seedInstance(runtime, "fp-prf_a", "prf_a", {
      running: false,
      finishedAt: "2026-12-22T05:59:00.000Z",
    });
    const { executor } = makeReconcileExecutor(runtime);
    const result = await executor.reconcile(ASSIGNMENTS);
    expect(result.twinsReaped).toEqual([]);
    expect(runtime.removeCalls).toEqual([]);
    expect(runtime.instances.has("fp-prf_a")).toBe(true);
  });

  test("keeps a lone stopped fp- instance with no sibling", async () => {
    const runtime = new FakeRuntime();
    seedInstance(runtime, "fp-prf_a", "prf_a", {
      running: false,
      finishedAt: "2026-12-22T05:00:00.000Z",
    });
    const { executor } = makeReconcileExecutor(runtime);
    const result = await executor.reconcile(ASSIGNMENTS);
    expect(result.twinsReaped).toEqual([]);
    expect(runtime.removeCalls).toEqual([]);
    expect(runtime.instances.has("fp-prf_a")).toBe(true);
  });

  test("keeps a stopped fp- twin whose finish time is unknown", async () => {
    const runtime = new FakeRuntime();
    seedInstance(runtime, "user-1/prf_a", "prf_a", { running: true });
    seedInstance(runtime, "fp-prf_a", "prf_a", {
      running: false,
      finishedAt: null,
    });
    const { executor } = makeReconcileExecutor(runtime);
    const result = await executor.reconcile(ASSIGNMENTS);
    expect(result.twinsReaped).toEqual([]);
    expect(runtime.removeCalls).toEqual([]);
    expect(runtime.instances.has("fp-prf_a")).toBe(true);
  });
});

describe("CommandExecutor.reconcile orphan records", () => {
  const NOW = "2026-12-22T06:00:00.000Z";

  function makeRecordExecutor(args: {
    records: Array<{ id: string }>;
    serviceRemove?: (id: string) => Promise<void>;
  }) {
    const auditEntries: Array<{ actor: string; action: string; detail?: string | null }> = [];
    const serviceRemoved: Array<{ id: string; deleteData?: boolean }> = [];
    const repoRemoved: string[] = [];
    const host = {
      runtime: new FakeRuntime(),
      blobs: new FakeBlobStore(),
      data: async () => {
        throw new Error("data access is not used by reconcile");
      },
    } as unknown as BrowserHost;
    const executor = new CommandExecutor({
      service: {
        remove: async (id: string, opts?: { deleteData?: boolean }) => {
          serviceRemoved.push({ id, deleteData: opts?.deleteData });
          if (args.serviceRemove) await args.serviceRemove(id);
        },
      } as unknown as BrowserService,
      repo: {
        list: async () => args.records,
        remove: async (id: string) => {
          repoRemoved.push(id);
        },
      } as unknown as ProfileRepo,
      host,
      audit: {
        record: async (entry) => {
          auditEntries.push(entry);
        },
      },
      events: { emit: () => {} },
      epochs: {
        isStale: () => false,
        getEpoch: () => undefined,
        noteEpoch: () => {},
      } as unknown as EventStore,
      nowIso: () => NOW,
      agentVersion: "test",
    });
    return { executor, auditEntries, serviceRemoved, repoRemoved };
  }

  const ASSIGNMENTS = [
    { profileId: "prf_a", ownershipEpoch: 3, state: "stopped" as const },
  ];

  test("removes an unassigned record with no instance through the service", async () => {
    const { executor, auditEntries, serviceRemoved } = makeRecordExecutor({
      records: [{ id: "prf_a" }, { id: "prf_gone" }],
    });
    const result = await executor.reconcile(ASSIGNMENTS);
    expect(result.orphanRecordsRemoved).toEqual(["prf_gone"]);
    expect(serviceRemoved).toEqual([{ id: "prf_gone", deleteData: true }]);
    expect(
      auditEntries.some((entry) => (entry.detail ?? "").includes("orphan-record")),
    ).toBe(true);
  });

  test("keeps an assigned record that has no instance", async () => {
    const { executor, serviceRemoved } = makeRecordExecutor({
      records: [{ id: "prf_a" }],
    });
    const result = await executor.reconcile(ASSIGNMENTS);
    expect(result.orphanRecordsRemoved).toEqual([]);
    expect(serviceRemoved).toEqual([]);
  });

  test("falls back to dropping the record when the service removal fails", async () => {
    const { executor, repoRemoved } = makeRecordExecutor({
      records: [{ id: "prf_gone" }],
      serviceRemove: async () => {
        throw new Error("volume busy");
      },
    });
    const result = await executor.reconcile(ASSIGNMENTS);
    expect(result.orphanRecordsRemoved).toEqual(["prf_gone"]);
    expect(repoRemoved).toEqual(["prf_gone"]);
  });
});

describe("CommandExecutor node.update platform key retirement", () => {
  test("dispatches platformRetireKeyId to retirement handlers", async () => {
    const retired: string[] = [];
    const executor = new CommandExecutor({
      service: {} as unknown as BrowserService,
      repo: {
        list: async () => [],
        remove: async () => {},
      } as unknown as ProfileRepo,
      host: {
        runtime: new FakeRuntime(),
        blobs: new FakeBlobStore(),
        data: async () => {
          throw new Error("data access is not used by node.update");
        },
      } as unknown as BrowserHost,
      audit: { record: async () => {} },
      events: { emit: () => {} },
      epochs: {
        isStale: () => false,
        getEpoch: () => undefined,
        noteEpoch: () => {},
      } as unknown as EventStore,
      nowIso: () => "2026-12-22T06:00:00.000Z",
      agentVersion: "test",
      onPlatformKeyRetirement: (keyId) => {
        retired.push(keyId);
      },
    });
    const result = await executor.execute("node.update", "cmd-1", {
      latestAgentVersion: "test",
      platformRetireKeyId: "platform-1",
    });
    expect(result.ok).toBe(true);
    expect(retired).toEqual(["platform-1"]);
  });
});
