/**
 * NodeLink command executor: maps protocol commands onto the shared
 * BrowserService / BrowserHost ports, enforces ownership epochs and
 * drain state, audits every command, and reconciles local runtime
 * ownership against the cloud's assignment table.
 */

import { createHash, randomBytes } from "node:crypto";
import {
  guestEnv,
  type NodeLinkAuditEntry,
  type NodeLinkCommandPayloads,
  type NodeLinkCommandResults,
  type NodeLinkCommandType,
  type NodeLinkErrorReason,
  type NodeLinkEventType,
  type NodeLinkInstance,
  type NodeLinkOwnershipAssignment,
  type NodeLinkProfileRecord,
  type NodeLinkResult,
} from "@veltab/contract";
import type { BrowserService, ProfileRecord, ProfileRepo } from "@veltab/browser";
import {
  INSTANCE_LABELS,
  type BrowserHost,
  type Instance,
  type ProfileData,
} from "@veltab/host";
import type { DataRelayExecutorPort } from "./data-relay";
import type { EventStore } from "./events";
import { frameError, NodeLinkError } from "./signing";

export interface ExecutorDeps {
  service: BrowserService;
  repo: ProfileRepo;
  host: BrowserHost;
  audit: {
    record(entry: { actor: string; action: string; detail?: string | null }): Promise<void>;
  };
  events: {
    emit(type: NodeLinkEventType, payloadWithoutSeq: unknown): void;
  };
  epochs: EventStore;
  /** WP6-B data relay for data.fetch / data.wsOpen commands. */
  dataRelay?: DataRelayExecutorPort;
  fetchImpl?: typeof fetch;
  nowIso(): string;
  agentVersion: string;
  onPlatformKeyRotation?(publicKey: string, keyId: string): void;
  onPlatformKeyRetirement?(keyId: string): void;
  onDrain?(reason?: string): void;
}

export interface ReconcileResult {
  kept: string[];
  destroyed: string[];
  orphansDestroyed: string[];
  orphanRecordsRemoved: string[];
  twinsReaped: string[];
}

/** Grace before a stopped duplicate data shell counts as a leftover. */
const TWIN_REAP_GRACE_MS = 10 * 60_000;

/** Convert a NodeLink profile record into the domain record. */
export function toProfileRecord(record: NodeLinkProfileRecord): ProfileRecord {
  const out: ProfileRecord = {
    id: record.id,
    displayName: record.displayName,
    seed: record.seed,
    timezone: record.timezone,
    language: record.language,
    proxyUri: record.proxyUri,
    engine: record.engine,
    platform: record.platform,
    screenOverride: record.screenOverride,
    extensions: [...record.extensions],
    kasmPassword: record.kasmPassword,
    tags: [...record.tags],
    startUrl: record.startUrl,
    cameraPassthrough: record.cameraPassthrough,
    idleStopMinutes: record.idleStopMinutes,
    createdAt: record.createdAt,
    updatedAt: record.createdAt,
  };
  if (record.autoSnapshotHours !== undefined) out.autoSnapshotHours = record.autoSnapshotHours;
  if (record.pinned !== undefined) out.pinned = record.pinned;
  if (record.resident !== undefined) out.resident = record.resident;
  return out;
}

/** Convert a domain profile record into the NodeLink profile shape. */
export function toNodeLinkProfile(record: ProfileRecord): NodeLinkProfileRecord {
  const out: NodeLinkProfileRecord = {
    id: record.id,
    displayName: record.displayName,
    seed: record.seed,
    timezone: record.timezone,
    language: record.language,
    proxyUri: record.proxyUri,
    engine: record.engine === "" ? "chromium" : record.engine,
    platform: record.platform,
    screenOverride: record.screenOverride,
    extensions: [...record.extensions],
    kasmPassword: record.kasmPassword,
    tags: [...record.tags],
    startUrl: record.startUrl,
    cameraPassthrough: record.cameraPassthrough,
    idleStopMinutes: record.idleStopMinutes,
    createdAt: record.createdAt,
  };
  if (record.autoSnapshotHours !== undefined) out.autoSnapshotHours = record.autoSnapshotHours;
  if (record.pinned !== undefined) out.pinned = record.pinned;
  if (record.resident !== undefined) out.resident = record.resident;
  return out;
}

function toNodeLinkInstance(instance: Instance): NodeLinkInstance {
  return {
    ref: instance.ref,
    image: instance.image,
    running: instance.running,
    startedAt: instance.startedAt ?? null,
    labels: instance.labels,
  };
}

function isNotFoundError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const candidate = error as {
    wireStatus?: unknown;
    status?: unknown;
    message?: unknown;
  };
  if (
    candidate.wireStatus === "NOT_FOUND" ||
    candidate.wireStatus === 404 ||
    candidate.status === "NOT_FOUND" ||
    candidate.status === 404
  ) {
    return true;
  }
  return (
    typeof candidate.message === "string" && /\bnot found\b/i.test(candidate.message)
  );
}

function profileIdOfRef(ref: string, labels?: Record<string, string>): string {
  return labels?.[INSTANCE_LABELS.profile] ?? (ref.startsWith("fp-") ? ref.slice(3) : ref);
}

function sha256HexOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Strip URL query strings (presigned signatures) and bound the message length. */
export function redactMessage(message: string): string {
  const redacted = message.replace(
    /(https?:\/\/[^\s?#]+)\?[^\s#]*/g,
    "$1?…",
  );
  return redacted.slice(0, 300);
}

export class CommandExecutor {
  private readonly deps: ExecutorDeps;
  private readonly platformKeyRotationHandlers: Array<
    (publicKey: string, keyId: string) => void
  > = [];
  private readonly platformKeyRetirementHandlers: Array<
    (keyId: string) => void
  > = [];
  private draining = false;

  constructor(deps: ExecutorDeps) {
    this.deps = deps;
    if (deps.onPlatformKeyRotation) {
      this.platformKeyRotationHandlers.push(deps.onPlatformKeyRotation);
    }
    if (deps.onPlatformKeyRetirement) {
      this.platformKeyRetirementHandlers.push(deps.onPlatformKeyRetirement);
    }
  }

  /** Register an additional platform key rotation observer (the client). */
  addPlatformKeyRotationHandler(
    handler: (publicKey: string, keyId: string) => void,
  ): void {
    this.platformKeyRotationHandlers.push(handler);
  }

  /** Register an additional platform key retirement observer (the client). */
  addPlatformKeyRetirementHandler(handler: (keyId: string) => void): void {
    this.platformKeyRetirementHandlers.push(handler);
  }

  async execute(
    type: NodeLinkCommandType,
    id: string,
    payload: unknown,
  ): Promise<NodeLinkResult<unknown>> {
    const at = this.deps.nowIso();
    let result: NodeLinkResult<unknown>;
    try {
      if (
        this.draining &&
        (type === "profile.create" || type === "profile.start" || type === "instance.start")
      ) {
        throw new NodeLinkError("NODELINK_DRAINING", "node is draining");
      }
      const value = await this.dispatch(type, id, payload);
      result = { ok: true, result: value };
    } catch (error) {
      const reason = this.mapError(type, error);
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, error: frameError(reason, message) };
    }

    const entry: NodeLinkAuditEntry = {
      at,
      commandType: type,
      commandId: id,
      result: result.ok ? "ok" : "error",
    };
    if (!result.ok) entry.reason = result.error.reason;

    // Audit detail carries the outcome only, never result payloads:
    // profile records hold kasmPassword and data.* results hold file
    // bytes, and secrets are never logged (spec §13).
    const detail: Record<string, unknown> = {
      commandId: id,
      result: result.ok ? "ok" : result.error.reason,
    };
    if (!result.ok) {
      detail.message = redactMessage(result.error.message);
    }
    if (type === "profile.clone") {
      detail.requestedId = (payload as NodeLinkCommandPayloads["profile.clone"]).newProfileId;
      if (result.ok) {
        const cloned = result.result as NodeLinkCommandResults["profile.clone"];
        detail.actualId = cloned.profile.id;
      }
    }
    await this.deps.audit.record({
      actor: "cloud",
      action: `nodelink.${type}`,
      detail: JSON.stringify(detail),
    });
    this.deps.events.emit("audit", { entries: [entry] });
    return result;
  }

  private mapError(type: NodeLinkCommandType, error: unknown): NodeLinkErrorReason {
    if (error instanceof NodeLinkError) return error.reason;
    if (isNotFoundError(error)) {
      if (type.startsWith("snapshot.")) return "NODELINK_SNAPSHOT_NOT_FOUND";
      if (type.startsWith("instance.")) return "NODELINK_INSTANCE_NOT_FOUND";
      return "NODELINK_PROFILE_NOT_FOUND";
    }
    return "NODELINK_INTERNAL";
  }

  private async dispatch(
    type: NodeLinkCommandType,
    id: string,
    payload: unknown,
  ): Promise<unknown> {
    switch (type) {
      case "instance.start": {
        const p = payload as NodeLinkCommandPayloads["instance.start"];
        const profileId = profileIdOfRef(p.spec.ref, p.spec.labels);
        if (this.deps.epochs.isStale(profileId, p.ownershipEpoch)) {
          throw new NodeLinkError(
            "NODELINK_STALE_EPOCH",
            `stale ownership epoch ${p.ownershipEpoch} for profile ${profileId}`,
          );
        }
        const snapshotToken =
          p.guest.snapshotToken && p.guest.snapshotToken.length > 0
            ? p.guest.snapshotToken
            : randomBytes(18).toString("base64url");
        const guest = { ...p.guest, snapshotToken };
        const instance = await this.deps.host.runtime.start({
          ref: p.spec.ref,
          image: p.spec.image,
          platform: p.spec.platform,
          env: guestEnv(guest),
          labels: p.spec.labels,
          resources: p.spec.resources
            ? {
                vcpu: p.spec.resources.vcpuMilli / 1000,
                memoryMib: p.spec.resources.memoryMib,
                diskMb: p.spec.resources.diskMb,
              }
            : undefined,
          placement: p.spec.placement ?? undefined,
        });
        this.deps.service.noteSnapshotToken(profileId, snapshotToken);
        this.deps.epochs.noteEpoch(profileId, p.ownershipEpoch);
        return toNodeLinkInstance(instance);
      }
      case "instance.stop": {
        const p = payload as NodeLinkCommandPayloads["instance.stop"];
        await this.deps.host.runtime.stop(p.ref);
        this.deps.service.forgetSnapshotToken(profileIdOfRef(p.ref, undefined));
        return { ok: true };
      }
      case "instance.inspect": {
        const p = payload as NodeLinkCommandPayloads["instance.inspect"];
        const instance = await this.deps.host.runtime.inspect(p.ref);
        return instance ? toNodeLinkInstance(instance) : null;
      }
      case "instance.remove": {
        const p = payload as NodeLinkCommandPayloads["instance.remove"];
        await this.deps.host.runtime.remove(p.ref);
        return { ok: true };
      }
      case "instance.list": {
        const p = payload as NodeLinkCommandPayloads["instance.list"];
        const instances = await this.deps.host.runtime.list(
          p.labels ? { labels: p.labels } : undefined,
        );
        return { instances: instances.map(toNodeLinkInstance) };
      }
      case "profile.create": {
        const p = payload as NodeLinkCommandPayloads["profile.create"];
        const existing = await this.deps.repo.get(p.profile.id);
        if (existing) return { profile: toNodeLinkProfile(existing) };
        const record = toProfileRecord(p.profile);
        await this.deps.repo.add(record);
        return { profile: toNodeLinkProfile(record) };
      }
      case "profile.update": {
        const p = payload as NodeLinkCommandPayloads["profile.update"];
        const updated = await this.deps.service.update(p.profileId, p.patch);
        return { profile: toNodeLinkProfile(updated) };
      }
      case "profile.remove": {
        const p = payload as NodeLinkCommandPayloads["profile.remove"];
        await this.deps.service.remove(p.profileId, { deleteData: p.deleteData });
        return { ok: true };
      }
      case "profile.start": {
        const p = payload as NodeLinkCommandPayloads["profile.start"];
        if (this.deps.epochs.isStale(p.profileId, p.ownershipEpoch)) {
          throw new NodeLinkError(
            "NODELINK_STALE_EPOCH",
            `stale ownership epoch ${p.ownershipEpoch} for profile ${p.profileId}`,
          );
        }
        await this.deps.service.start(p.profileId);
        const status = await this.deps.service.status(p.profileId);
        if (!status.exists) {
          throw new NodeLinkError(
            "NODELINK_PROFILE_NOT_FOUND",
            `profile ${p.profileId} not found`,
          );
        }
        const state = status.running ? "running" : "failed";
        this.deps.epochs.noteEpoch(p.profileId, p.ownershipEpoch);
        const at = this.deps.nowIso();
        const ownershipEpoch = this.deps.epochs.getEpoch(p.profileId) ?? 0;
        this.deps.events.emit("metering.edge", {
          profileId: p.profileId,
          edge: "started",
          at,
          ownershipEpoch,
        });
        this.deps.events.emit("profile.stateChanged", {
          profileId: p.profileId,
          state,
          at,
        });
        return { profileId: p.profileId, state };
      }
      case "profile.stop": {
        const p = payload as NodeLinkCommandPayloads["profile.stop"];
        await this.deps.service.stop(p.profileId);
        const at = this.deps.nowIso();
        const ownershipEpoch = this.deps.epochs.getEpoch(p.profileId) ?? 0;
        this.deps.events.emit("metering.edge", {
          profileId: p.profileId,
          edge: "stopped",
          at,
          ownershipEpoch,
        });
        this.deps.events.emit("profile.stateChanged", {
          profileId: p.profileId,
          state: "stopped",
          at,
        });
        return { profileId: p.profileId, state: "stopped" };
      }
      case "profile.clone": {
        const p = payload as NodeLinkCommandPayloads["profile.clone"];
        const cloned = await this.deps.service.clone(p.profileId, p.displayName);
        return { profile: toNodeLinkProfile(cloned) };
      }
      case "snapshot.create":
        return this.createSnapshot(payload as NodeLinkCommandPayloads["snapshot.create"]);
      case "snapshot.restore":
        return this.restoreSnapshot(payload as NodeLinkCommandPayloads["snapshot.restore"]);
      case "snapshot.list": {
        const p = payload as NodeLinkCommandPayloads["snapshot.list"];
        const snapshots = await this.deps.service.listSnapshots(p.profileId);
        return { snapshots };
      }
      case "snapshot.delete": {
        const p = payload as NodeLinkCommandPayloads["snapshot.delete"];
        await this.deps.service.deleteSnapshot(p.profileId, p.name);
        return { ok: true };
      }
      case "data.listExtensions":
      case "data.installExtension":
      case "data.removeExtension":
      case "data.listDownloads":
      case "data.download":
      case "data.upload":
      case "data.diskUsage":
      case "data.cleanCache":
      case "data.logs":
        return this.dispatchData(type, payload);
      case "data.fetch": {
        const relay = this.requireDataRelay();
        const p = payload as NodeLinkCommandPayloads["data.fetch"];
        return relay.fetchCommand(id, p);
      }
      case "data.wsOpen": {
        const relay = this.requireDataRelay();
        const p = payload as NodeLinkCommandPayloads["data.wsOpen"];
        return relay.wsOpenCommand(p);
      }
      case "session.tick": {
        const p = payload as NodeLinkCommandPayloads["session.tick"];
        const applied: string[] = [];
        for (const decision of p.decisions) {
          try {
            if (decision.action === "stop") {
              await this.deps.service.stop(decision.profileId);
            } else if (decision.action === "restart") {
              await this.deps.service.stop(decision.profileId);
              await this.deps.service.start(decision.profileId);
            } else if (decision.action === "snapshot") {
              await this.deps.service.createSnapshot(
                decision.profileId,
                `tick-${Date.now()}`,
              );
            }
            applied.push(decision.profileId);
          } catch {
            // One failed decision never blocks the rest of the tick.
          }
        }
        return { applied };
      }
      case "node.drain": {
        const p = payload as NodeLinkCommandPayloads["node.drain"];
        this.draining = true;
        this.deps.onDrain?.(p.reason);
        const instances = await this.deps.host.runtime.list();
        const runningCount = instances.filter((instance) => instance.running).length;
        return { draining: true, runningCount };
      }
      case "node.update": {
        const p = payload as NodeLinkCommandPayloads["node.update"];
        if (p.platformPublicKey !== undefined && p.platformKeyId !== undefined) {
          for (const handler of this.platformKeyRotationHandlers) {
            handler(p.platformPublicKey, p.platformKeyId);
          }
        }
        if (p.platformRetireKeyId !== undefined) {
          for (const handler of this.platformKeyRetirementHandlers) {
            handler(p.platformRetireKeyId);
          }
        }
        return {
          agentVersion: this.deps.agentVersion,
          updateAvailable: p.latestAgentVersion !== this.deps.agentVersion,
        };
      }
    }
  }

  private requireDataRelay(): DataRelayExecutorPort {
    if (!this.deps.dataRelay) {
      throw new NodeLinkError("NODELINK_INTERNAL", "data relay is not configured");
    }
    return this.deps.dataRelay;
  }

  private async requireProfile(profileId: string): Promise<void> {
    const record = await this.deps.repo.get(profileId);
    if (!record) {
      throw new NodeLinkError(
        "NODELINK_PROFILE_NOT_FOUND",
        `profile ${profileId} not found`,
      );
    }
  }

  private async dispatchData(type: NodeLinkCommandType, payload: unknown): Promise<unknown> {
    if (type === "data.listExtensions") {
      const p = payload as NodeLinkCommandPayloads["data.listExtensions"];
      await this.requireProfile(p.profileId);
      const names = await this.deps.service.listExtensions(p.profileId);
      return { extensions: names.map((name) => ({ name })) };
    }
    if (type === "data.installExtension") {
      const p = payload as NodeLinkCommandPayloads["data.installExtension"];
      await this.requireProfile(p.profileId);
      const name = await this.deps.service.installExtension(
        p.profileId,
        Buffer.from(p.contentBase64, "base64"),
      );
      return { name };
    }
    if (type === "data.removeExtension") {
      const p = payload as NodeLinkCommandPayloads["data.removeExtension"];
      await this.requireProfile(p.profileId);
      await this.deps.service.removeExtension(p.profileId, p.name);
      return { ok: true };
    }
    if (type === "data.listDownloads") {
      const p = payload as NodeLinkCommandPayloads["data.listDownloads"];
      await this.requireProfile(p.profileId);
      const data = await this.profileData(p.profileId);
      const downloads = await data.listDownloads();
      return {
        downloads: downloads.map((entry) => ({
          filename: entry.filename,
          sizeBytes: entry.sizeBytes,
        })),
      };
    }
    if (type === "data.download") {
      const p = payload as NodeLinkCommandPayloads["data.download"];
      await this.requireProfile(p.profileId);
      const data = await this.profileData(p.profileId);
      const result = await data.download(p.filename);
      return { filename: result.filename, contentBase64: result.contentBase64 };
    }
    if (type === "data.upload") {
      const p = payload as NodeLinkCommandPayloads["data.upload"];
      await this.requireProfile(p.profileId);
      const data = await this.profileData(p.profileId);
      await data.upload(p.name, Buffer.from(p.contentBase64, "base64"));
      return { ok: true };
    }
    if (type === "data.diskUsage") {
      const p = payload as NodeLinkCommandPayloads["data.diskUsage"];
      await this.requireProfile(p.profileId);
      return this.deps.service.diskUsage(p.profileId);
    }
    if (type === "data.cleanCache") {
      const p = payload as NodeLinkCommandPayloads["data.cleanCache"];
      await this.requireProfile(p.profileId);
      return this.deps.service.cleanCache(p.profileId);
    }
    const p = payload as NodeLinkCommandPayloads["data.logs"];
    await this.requireProfile(p.profileId);
    const logs = await this.deps.service.logs(p.profileId);
    return { logs };
  }

  private async profileData(profileId: string): Promise<ProfileData> {
    return this.deps.service.dataAccessFor(profileId);
  }

  private async createSnapshot(
    p: NodeLinkCommandPayloads["snapshot.create"],
  ): Promise<NodeLinkCommandResults["snapshot.create"]> {
    const bytes = await this.deps.service.readDataArchive(p.profileId);
    const sha256 = sha256HexOf(bytes);
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    const response = await fetchImpl(p.upload.url, {
      method: "PUT",
      body: bytes as unknown as BodyInit,
    });
    if (!response.ok) {
      throw new NodeLinkError(
        "NODELINK_INTERNAL",
        `snapshot upload failed with status ${response.status}`,
      );
    }
    this.deps.epochs.noteEpoch(p.profileId, p.ownershipEpoch);
    const at = this.deps.nowIso();
    this.deps.events.emit("snapshot.done", {
      profileId: p.profileId,
      name: p.label,
      sizeBytes: bytes.byteLength,
      sha256,
      ownershipEpoch: p.ownershipEpoch,
      at,
    });
    return {
      name: p.label,
      sizeBytes: bytes.byteLength,
      sha256,
      createdAt: at,
    };
  }

  private async restoreSnapshot(
    p: NodeLinkCommandPayloads["snapshot.restore"],
  ): Promise<NodeLinkCommandResults["snapshot.restore"]> {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    const response = await fetchImpl(p.download.url, { method: "GET" });
    if (!response.ok) {
      throw new NodeLinkError(
        "NODELINK_INTERNAL",
        `snapshot download failed with status ${response.status}`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== p.sizeBytes) {
      throw new NodeLinkError(
        "NODELINK_INVALID_PAYLOAD",
        `snapshot size mismatch: expected ${p.sizeBytes}, got ${bytes.byteLength}`,
      );
    }
    const digest = sha256HexOf(bytes);
    if (digest !== p.sha256) {
      throw new NodeLinkError(
        "NODELINK_INVALID_PAYLOAD",
        `snapshot sha256 mismatch: expected ${p.sha256}, got ${digest}`,
      );
    }
    await this.deps.service.restoreDataArchive(p.profileId, bytes);
    this.deps.epochs.noteEpoch(p.profileId, p.ownershipEpoch);
    return { ok: true };
  }

  /** Reconcile local runtime ownership with the cloud assignment table. */
  async reconcile(assignments: NodeLinkOwnershipAssignment[]): Promise<ReconcileResult> {
    const local = await this.deps.host.runtime.list({
      labels: { [INSTANCE_LABELS.managedBy]: "veltab" },
    });
    const byProfile = new Map(
      assignments.map((assignment) => [assignment.profileId, assignment]),
    );
    const kept: string[] = [];
    const destroyed: string[] = [];
    const orphansDestroyed: string[] = [];
    const keptInstances: Instance[] = [];

    for (const instance of local) {
      const profileId = profileIdOfRef(instance.ref, instance.labels);
      const assignment = byProfile.get(profileId);
      const localEpoch = this.deps.epochs.getEpoch(profileId);
      if (
        assignment &&
        (localEpoch === undefined || assignment.ownershipEpoch === localEpoch)
      ) {
        kept.push(profileId);
        keptInstances.push(instance);
        this.deps.epochs.noteEpoch(profileId, assignment.ownershipEpoch);
        continue;
      }
      const outcome = assignment ? "destroyed" : "orphan";
      await this.deps.host.runtime.remove(instance.ref);
      await this.deps.repo.remove(profileId);
      await this.deps.audit.record({
        actor: "cloud",
        action: "nodelink.reconcile",
        detail: JSON.stringify({
          profileId,
          ref: instance.ref,
          outcome,
          ...(assignment
            ? {
                localEpoch: localEpoch ?? null,
                assignmentEpoch: assignment.ownershipEpoch,
              }
            : {}),
        }),
      });
      if (assignment) destroyed.push(profileId);
      else orphansDestroyed.push(profileId);
    }
    const orphanRecordsRemoved = await this.reapOrphanRecords(
      byProfile,
      new Set(
        local.map((instance) => profileIdOfRef(instance.ref, instance.labels)),
      ),
    );
    const twinsReaped = await this.reapStaleTwins(keptInstances);
    return { kept, destroyed, orphansDestroyed, orphanRecordsRemoved, twinsReaped };
  }

  /**
   * Remove local profile records the cloud no longer assigns to
   * this node and that have no instance left: the instance loop
   * above only visits profiles with a container, so a deleted
   * profile whose container was removed first (or never created)
   * would otherwise keep its record, data volume, and blobs
   * forever. Removal goes through the profile service so the data
   * volume and stored blobs go with the record; a service failure
   * still drops the record itself so the sweep converges.
   */
  private async reapOrphanRecords(
    assignments: Map<string, NodeLinkOwnershipAssignment>,
    instanceProfileIds: Set<string>,
  ): Promise<string[]> {
    const records = await this.deps.repo.list();
    const removed: string[] = [];
    for (const record of records) {
      if (assignments.has(record.id) || instanceProfileIds.has(record.id)) {
        continue;
      }
      try {
        await this.deps.service.remove(record.id, { deleteData: true });
      } catch {
        await this.deps.repo.remove(record.id);
      }
      await this.deps.audit.record({
        actor: "cloud",
        action: "nodelink.reconcile",
        detail: JSON.stringify({
          profileId: record.id,
          outcome: "orphan-record",
        }),
      });
      removed.push(record.id);
    }
    return removed;
  }

  /**
   * Reap stale duplicate data shells: a stopped "fp-<id>" container
   * next to another instance of the same profile is a data cycle's
   * leftover (or a crash's, mid-cycle). It serves nothing — the
   * profile's data lives in the shared store — but left in place it
   * shadows the real instance for name-based addressing. Only the
   * shell is removed (the data stays with the surviving instance),
   * only when a sibling instance exists, and only once the shell
   * has been stopped past the grace window, so a data cycle in
   * flight is never reaped from under itself.
   */
  private async reapStaleTwins(keptInstances: Instance[]): Promise<string[]> {
    const byProfile = new Map<string, Instance[]>();
    for (const instance of keptInstances) {
      const profileId = profileIdOfRef(instance.ref, instance.labels);
      const group = byProfile.get(profileId) ?? [];
      group.push(instance);
      byProfile.set(profileId, group);
    }
    const nowMs = Date.parse(this.deps.nowIso());
    const reaped: string[] = [];
    for (const [profileId, group] of byProfile) {
      if (group.length < 2) continue;
      for (const instance of group) {
        if (instance.running || !instance.ref.startsWith("fp-")) continue;
        const inspected = await this.deps.host.runtime.inspect(instance.ref);
        const finishedAt = inspected?.finishedAt
          ? Date.parse(inspected.finishedAt)
          : Number.NaN;
        if (!Number.isFinite(finishedAt) || nowMs - finishedAt < TWIN_REAP_GRACE_MS) {
          continue;
        }
        await this.deps.host.runtime.remove(instance.ref, { withData: false });
        await this.deps.audit.record({
          actor: "cloud",
          action: "nodelink.reconcile",
          detail: JSON.stringify({
            profileId,
            ref: instance.ref,
            outcome: "twin-reaped",
            finishedAt: inspected?.finishedAt ?? null,
          }),
        });
        reaped.push(profileId);
      }
    }
    return reaped;
  }
}
