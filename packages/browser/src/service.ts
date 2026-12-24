/**
 * The runtime-blind profile service: the whole lifecycle both
 * editions expose over /v1. It owns only domain decisions —
 * validation, engine/env derivation, the snapshot-before-stop /
 * restore-before-start cycle on ephemeral runtimes, snapshot cap +
 * prune, extension staging, backup archives, and the watchdog
 * policy tick — and drives them through the BrowserHost port
 * (@veltab/host). Ported from the Go agent (internal/profile,
 * internal/watchdog); behavior parity is covered by the FakeHost
 * test suite.
 */

import { DEFAULTS, guestEnv, type EngineId, type GuestSpec } from "@veltab/contract";
import type { BlobStore, BrowserHost, ProfileData } from "@veltab/host";
import { untarGz, tarGz, writeTar, type TarEntry } from "@veltab/host";
import { engineDescriptor } from "./engines";
import {
  effectiveEngine,
  isMaskedProxy,
  normalizeLanguage,
  normalizeStartUrl,
  normalizeTags,
  normalizeTimezone,
  validateEngine,
  validateName,
  validatePlatform,
  validateSeed,
  ValidationError,
  type ProfileRecord,
} from "./model";
import { parseProxyUri } from "./proxy";
import { emptyLeaseEntry, LeaseManager, leaseSnapshot, type LeaseSnapshot } from "./lease";
import { evaluateSessionPolicy } from "./session-policy";
import { maximizeFirstWindow } from "./window";
import { isValidExtensionName, planExtensionInstall } from "./zip";
import type {
  BrowserService,
  BrowserServiceDeps,
  GeoResult,
  LeaseOps,
  NewProfileInput,
  ProfileStatus,
  SnapshotEntry,
} from "./ports";

const INSTANCE_PREFIX = "fp-";
const MANAGED_LABEL = "veltab";

const DATA_READINESS_MAX_ATTEMPTS = 6;
const DATA_READINESS_BASE_DELAY_MS = 400;
const DATA_READINESS_MAX_DELAY_MS = 2_000;

const TRANSIENT_DATA_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CLOSED",
]);

const TRANSIENT_DATA_MESSAGES = ["fetch failed", "socket hang up", "econnrefused", "econnreset"];

/** Connection-level failures worth retrying while a temporary sidecar boots. */
function isTransientDataError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const candidate = current as Error & {
      code?: unknown;
      cause?: unknown;
      status?: unknown;
    };
    if (typeof candidate.status === "number" && candidate.status >= 400 && candidate.status < 500) {
      return false;
    }
    if (typeof candidate.code === "string" && TRANSIENT_DATA_CODES.has(candidate.code)) {
      return true;
    }
    const message = typeof candidate.message === "string" ? candidate.message.toLowerCase() : "";
    if (TRANSIENT_DATA_MESSAGES.some((needle) => message.includes(needle))) {
      return true;
    }
    current = candidate.cause;
  }
  return false;
}

/** BlobStore layout (one prefix per concern, stable across editions). */
export const BLOB_KEYS = {
  /** Latest /data archive for ephemeral-disk runtimes. */
  data: (id: string) => `profiles/${id}/data.tar.gz`,
  /** Named snapshots: profiles/<id>/snapshots/<name>.tar */
  snapshot: (id: string, name: string) => `profiles/${id}/snapshots/${name}`,
  snapshotsPrefix: (id: string) => `profiles/${id}/snapshots/`,
  /** Staged extension zips: profiles/<id>/extensions/<name>.zip */
  extension: (id: string, name: string) => `profiles/${id}/extensions/${name}.zip`,
  extensionsPrefix: (id: string) => `profiles/${id}/extensions/`,
} as const;

/**
 * Launch-time fields a running profile cannot change (others are
 * FAILED_PRECONDITION). proxyUri is deliberately exempt: a proxy
 * change on a running profile is saved and applies at the next
 * start — the gateway reports restartRequired, matching the cloud
 * API (ADR-0039 semantics).
 */
const RUNNING_BLOCKED = new Set(["platform", "screenOverride", "cameraPassthrough"]);

/** Scheduled snapshots kept per profile (the cloud scheduler's cap). */
const KEEP_SCHEDULED_SNAPSHOTS = 7;

export class DefaultBrowserService implements BrowserService {
  readonly leases = new LeaseManager();
  private readonly deps: BrowserServiceDeps;
  private readonly host: BrowserHost;
  private readonly blobs: BlobStore;
  /** Per-start sidecar tokens the service minted (ref -> token). */
  private readonly snapshotTokens = new Map<string, string>();
  /** Rolling-snapshot bookkeeping for the watchdog tick. */
  private readonly lastSnapshotAt = new Map<string, number>();
  /**
   * In-flight lifecycle transitions by profile id. start()/stop()
   * hold an entry for exactly the duration of the runtime work
   * they perform (container create + readiness, data snapshot +
   * container stop), so a status read mid-restart reports the
   * transition the container is actually in — the entry is set
   * and cleared by the operation itself, never by a timer.
   */
  private readonly lifecycleTransitions = new Map<string, "starting" | "stopping">();
  /** Retry pause injection point (tests replace it with a no-op). */
  private dataReadinessWait: (ms: number) => Promise<void> = sleep;

  constructor(deps: BrowserServiceDeps) {
    this.deps = deps;
    this.host = deps.host;
    this.blobs = deps.host.blobs;
  }

  /**
   * Retry data operations against a freshly started instance until its
   * sidecar is listening; HTTP errors are real failures and propagate.
   */
  private async withDataReadiness<T>(
    op: () => Promise<T>,
    wait: (ms: number) => Promise<void> = this.dataReadinessWait,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await op();
      } catch (error) {
        if (!isTransientDataError(error) || attempt >= DATA_READINESS_MAX_ATTEMPTS) {
          throw error;
        }
        const delayMs = Math.min(
          DATA_READINESS_BASE_DELAY_MS * attempt,
          DATA_READINESS_MAX_DELAY_MS,
        );
        await wait(delayMs);
      }
    }
  }

  // ---------------------------------------------------------------
  // Validation + derivation

  private async validateProxy(proxyUri: string): Promise<void> {
    parseProxyUri(proxyUri); // structural + scheme + mask rejection
    await this.deps.geo.assertProxyAllowed(proxyUri, this.deps.allowPrivateProxy ?? false);
  }

  private async resolveLocale(
    timezone: string,
    language: string,
    proxyUri: string | null,
  ): Promise<{ timezone: string; language: string }> {
    let tz = timezone.trim();
    let lang = language.trim();
    if (tz !== "" && tz !== "auto") tz = normalizeTimezone(tz);
    if (lang !== "" && lang !== "auto") lang = normalizeLanguage(lang);
    if (tz === "" || tz === "auto" || lang === "" || lang === "auto") {
      try {
        const detected = await this.deps.geo.detect({ proxyUri, force: false });
        if (tz === "" || tz === "auto") tz = detected.timezone ?? tz;
        if (lang === "" || lang === "auto") lang = detected.language ?? lang;
      } catch {
        // Detection is best-effort; the defaults below cover failure.
      }
    }
    if (tz === "" || tz === "auto") tz = "America/New_York";
    if (lang === "" || lang === "auto") lang = "en-US";
    return { timezone: tz, language: lang };
  }

  private engineOf(record: ProfileRecord): EngineId {
    return effectiveEngine(record.engine, this.deps.defaultEngine);
  }

  private guestSpec(record: ProfileRecord, snapshotToken?: string): GuestSpec {
    const descriptor = engineDescriptor(this.engineOf(record));
    return descriptor.guestSpec(
      {
        seed: record.seed,
        engine: this.engineOf(record),
        timezone: record.timezone,
        language: record.language,
        platform: record.platform,
        screenOverride: record.screenOverride,
        kasmPassword: record.kasmPassword,
        proxyUri: record.proxyUri,
        startUrl: record.startUrl,
        cameraPassthrough: record.cameraPassthrough,
      },
      { snapshotToken },
    );
  }

  private instanceRef(record: ProfileRecord): string {
    return INSTANCE_PREFIX + record.id;
  }

  private requireRecord(id: string): Promise<ProfileRecord> {
    return this.deps.repo.get(id).then((record) => {
      if (!record) {
        throw new (requireApiError())("NOT_FOUND", "profile not found", "PROFILE_NOT_FOUND");
      }
      return record;
    });
  }

  private async emit(
    event: "profile-upserted" | "profile-removed",
    profileId: string,
  ): Promise<void> {
    this.deps.events?.publish({ type: event, profileId });
  }

  private async audit(action: string, detail: unknown, actor = "system"): Promise<void> {
    await this.deps.audit.record({
      at: this.deps.clock.iso(),
      actor,
      action,
      detail: detail === undefined ? null : JSON.stringify(detail),
    });
  }

  // ---------------------------------------------------------------
  // Lifecycle

  async create(input: NewProfileInput): Promise<ProfileRecord> {
    const displayName = validateName(input.displayName);
    const existing = await this.deps.repo.byName(displayName);
    if (existing) {
      throw new (requireApiError())(
        "ALREADY_EXISTS",
        "profile name already exists",
        "PROFILE_NAME_EXISTS",
      );
    }
    if (input.seed !== undefined) validateSeed(input.seed, false);
    const platform = (input.platform ?? "").trim();
    validatePlatform(platform);
    const engine = (input.engine ?? "").trim();
    if (engine !== "") validateEngine(engine);
    const startUrl = normalizeStartUrl(input.startUrl ?? "");
    const tags = normalizeTags(input.tags ?? []);
    const proxyUri = (input.proxyUri ?? "").trim();
    if (proxyUri) {
      if (isMaskedProxy(proxyUri)) {
        throw new ValidationError("proxy is masked; enter the full proxy URI");
      }
      await this.validateProxy(proxyUri);
    }
    const { timezone, language } = await this.resolveLocale(
      input.timezone,
      input.language,
      proxyUri || null,
    );
    const now = this.deps.clock.now();
    const record: ProfileRecord = {
      id: this.deps.clock.randomId(),
      displayName,
      seed: input.seed ?? this.randomSeed(),
      timezone,
      language,
      proxyUri: proxyUri || null,
      proxyId: input.proxyId ?? null,
      engine: engine as ProfileRecord["engine"],
      platform,
      screenOverride: (input.screen ?? "").trim() || null,
      extensions: [],
      kasmPassword: this.deps.clock.randomToken(12),
      tags,
      startUrl: startUrl || null,
      cameraPassthrough: input.cameraPassthrough ?? false,
      idleStopMinutes: null,
      createdAt: this.deps.clock.iso(),
      updatedAt: this.deps.clock.iso(),
    };
    await this.deps.repo.add(record);
    await this.audit("profile_created", { profile: displayName, engine: this.engineOf(record) });
    await this.emit("profile-upserted", record.id);
    if (input.start) await this.start(record.id);
    return record;
  }

  private randomSeed(): number {
    // Deterministic under the injected Clock's randomId entropy is
    // not needed; a plain crypto draw matches the Go agent.
    const draw = new Uint32Array(1);
    crypto.getRandomValues(draw);
    const value = draw[0]! % (DEFAULTS.seedMax - DEFAULTS.seedMin + 1);
    return value + DEFAULTS.seedMin;
  }

  async get(id: string): Promise<ProfileRecord | null> {
    return this.deps.repo.get(id);
  }

  async list(): Promise<ProfileRecord[]> {
    return this.deps.repo.list();
  }

  async update(id: string, patch: Partial<ProfileRecord>): Promise<ProfileRecord> {
    const record = await this.requireRecord(id);
    const status = await this.rawStatus(record);
    for (const field of RUNNING_BLOCKED) {
      if (patch[field as keyof ProfileRecord] !== undefined && status.running) {
        throw new (requireApiError())(
          "FAILED_PRECONDITION",
          "stop the profile to change this setting",
          "PROFILE_RUNNING",
        );
      }
    }
    if (patch.displayName !== undefined) {
      const name = validateName(patch.displayName);
      const clash = await this.deps.repo.byName(name);
      if (clash && clash.id !== id) {
        throw new (requireApiError())(
          "ALREADY_EXISTS",
          "profile name already exists",
          "PROFILE_NAME_EXISTS",
        );
      }
      record.displayName = name;
    }
    if (patch.timezone !== undefined && patch.timezone !== record.timezone) {
      record.timezone = normalizeTimezone(patch.timezone);
    }
    if (patch.language !== undefined && patch.language !== record.language) {
      record.language = normalizeLanguage(patch.language);
    }
    if (patch.proxyUri !== undefined) {
      const proxyUri = patch.proxyUri === null ? "" : patch.proxyUri.trim();
      if (proxyUri !== "" && isMaskedProxy(proxyUri)) {
        throw new ValidationError("proxy is masked; enter the full proxy URI");
      }
      if (proxyUri !== "" && proxyUri !== record.proxyUri) {
        await this.validateProxy(proxyUri);
      }
      record.proxyUri = proxyUri === "" ? null : proxyUri;
      // A direct proxy edit detaches the library binding; only an
      // explicit proxyId in the same patch (bind/unbind through
      // the gateway) keeps or sets one.
      if (patch.proxyId === undefined) record.proxyId = null;
    }
    if (patch.proxyId !== undefined) {
      record.proxyId = patch.proxyId;
    }
    if (patch.tags !== undefined) record.tags = normalizeTags(patch.tags);
    if (patch.startUrl !== undefined) {
      record.startUrl = normalizeStartUrl(patch.startUrl ?? "") || null;
    }
    if (patch.platform !== undefined) {
      validatePlatform(patch.platform);
      record.platform = patch.platform;
    }
    if (patch.screenOverride !== undefined) {
      record.screenOverride = (patch.screenOverride ?? "").trim() || null;
    }
    if (patch.cameraPassthrough !== undefined) {
      record.cameraPassthrough = patch.cameraPassthrough;
    }
    if (patch.idleStopMinutes !== undefined) {
      record.idleStopMinutes = patch.idleStopMinutes;
    }
    if (patch.autoSnapshotHours !== undefined) {
      record.autoSnapshotHours = patch.autoSnapshotHours;
    }
    if (patch.pinned !== undefined) record.pinned = patch.pinned;
    if (patch.resident !== undefined) record.resident = patch.resident;
    record.updatedAt = this.deps.clock.iso();
    await this.deps.repo.update(record);
    await this.emit("profile-upserted", record.id);
    return record;
  }

  async remove(id: string, opts?: { deleteData?: boolean }): Promise<void> {
    const record = await this.requireRecord(id);
    const ref = this.instanceRef(record);
    if (this.host.runtime.caps.dataPersistsWhenStopped) {
      // Volumes live in the runtime; request their removal with the
      // instance. Ephemeral runtimes only have the instance itself.
      await this.removeInstanceWithData(ref, opts?.deleteData ?? true);
    } else {
      await this.host.runtime.remove(ref);
    }
    if (opts?.deleteData ?? true) {
      await this.deleteBlobs(BLOB_KEYS.snapshotsPrefix(id));
      await this.deleteBlobs(BLOB_KEYS.extensionsPrefix(id));
      await this.blobs.delete(BLOB_KEYS.data(id));
    }
    this.leases.delete(id);
    this.lifecycleTransitions.delete(id);
    this.lastSnapshotAt.delete(id);
    await this.deps.repo.remove(id);
    await this.audit("profile_deleted", { profile: record.displayName });
    await this.emit("profile-removed", id);
  }

  /** Removal hook persistent runtimes override (volume teardown). */
  protected async removeInstanceWithData(ref: string, deleteData: boolean): Promise<void> {
    void deleteData;
    await this.host.runtime.remove(ref);
  }

  // ---------------------------------------------------------------
  // Start / stop / status

  async start(id: string): Promise<void> {
    const record = await this.requireRecord(id);
    this.lifecycleTransitions.set(record.id, "starting");
    try {
      const ref = this.instanceRef(record);
      const descriptor = engineDescriptor(this.engineOf(record));
      const persists = this.host.runtime.caps.dataPersistsWhenStopped;
      const token = this.deps.clock.randomToken(24);
      this.snapshotTokens.set(ref, token);
      const env = guestEnv(this.guestSpec(record, token));
      if (!persists) {
        // The entrypoint holds browser launch until the sidecar
        // restore completes (see the guest contract).
        env["RESTORE_HOLD"] = "1";
      }
      const image = descriptor.image();
      await this.host.runtime.start({
        ref,
        image,
        env,
        labels: { "veltab.managed-by": MANAGED_LABEL, "veltab.profile": record.id },
      });
      this.leases.touch(record.id);
      const data = await this.dataAccess(record, token);
      if (!persists) {
        const blob = await this.blobs.get(BLOB_KEYS.data(record.id));
        if (blob) {
          await data.restore(blob, { hold: true });
          await this.stageExtensions(record, data);
          await data.skipRestore();
        } else {
          await data.skipRestore();
        }
      }
      await this.waitReady(record, descriptor.readinessService);
      if (descriptor.id === "chromium") {
        await this.maximizeWindow(record);
      }
      await this.audit("profile_started", { profile: record.displayName });
      await this.emit("profile-upserted", record.id);
    } finally {
      this.lifecycleTransitions.delete(record.id);
    }
  }

  async stop(id: string): Promise<void> {
    const record = await this.requireRecord(id);
    this.lifecycleTransitions.set(record.id, "stopping");
    try {
      const ref = this.instanceRef(record);
      if (!this.host.runtime.caps.dataPersistsWhenStopped) {
        // Snapshot /data before the disk disappears.
        const data = await this.dataAccess(record, this.snapshotTokens.get(ref));
        const archive = await data.readAll();
        await this.blobs.put(BLOB_KEYS.data(record.id), archive);
      }
      await this.host.runtime.stop(ref);
      this.snapshotTokens.delete(ref);
      await this.audit("profile_stopped", { profile: record.displayName });
      await this.emit("profile-upserted", record.id);
    } finally {
      this.lifecycleTransitions.delete(record.id);
    }
  }

  /** Data access hook persistent runtimes override for stopped instances. */
  protected async dataAccess(record: ProfileRecord, token?: string): Promise<ProfileData> {
    const ref = this.instanceRef(record);
    let snapshotToken = token;
    if (snapshotToken === undefined) {
      snapshotToken = await this.host.runtime.snapshotTokenOf?.(ref);
      if (snapshotToken === undefined) snapshotToken = this.snapshotTokens.get(ref);
    }
    return this.host.data(ref, { snapshotToken });
  }

  /**
   * Whether any runtime instance for the profile is running. Cloud
   * instances use `${userId}/${profileId}` refs, so a single inspect
   * of `fp-<id>` misses them; label lookup covers every edition, with
   * the old single-ref probe as fallback.
   */
  private async instanceRunning(record: ProfileRecord): Promise<boolean> {
    try {
      const instances = await this.host.runtime.list({
        labels: { "veltab.profile": record.id },
      });
      return instances.some((instance) => instance.running);
    } catch {
      return (await this.rawStatus(record)).running;
    }
  }

  /**
   * The current /data archive of a profile, however the runtime
   * stores it: read live when running; boot a persistent instance
   * for the read and stop it again; read the stop-time snapshot on
   * ephemeral runtimes. (Mirrors the Go agent's EnsureContainer
   * behavior for data operations.)
   */
  protected async readData(record: ProfileRecord): Promise<Uint8Array> {
    const running = await this.instanceRunning(record);
    if (running) {
      return (await this.dataAccess(record)).readAll();
    }
    if (this.host.runtime.caps.dataPersistsWhenStopped) {
      const ref = this.instanceRef(record);
      const createdByCycle = !(await this.instanceExists(ref));
      const token = this.deps.clock.randomToken(24);
      this.snapshotTokens.set(ref, token);
      const descriptor = engineDescriptor(this.engineOf(record));
      await this.host.runtime.start({
        ref,
        image: descriptor.image(),
        env: guestEnv(this.guestSpec(record, token)),
        labels: { "veltab.managed-by": MANAGED_LABEL, "veltab.profile": record.id },
      });
      try {
        return await this.withDataReadiness(async () => {
          const data = await this.dataAccess(record, token);
          return data.readAll();
        });
      } finally {
        await this.endDataCycle(ref, createdByCycle);
      }
    }
    return (await this.blobs.get(BLOB_KEYS.data(record.id))) ?? writeTar([]);
  }

  /**
   * Enforce the fill-the-desktop window state on a fresh Chromium
   * start. The engine sizes its initial window to the persona's
   * available screen at creation, overriding the launch flags and
   * the entrypoint's normalized window_placement (see window.ts),
   * so the state is set on the live browser over CDP once it is
   * ready. Best-effort: display state must never fail a start, so
   * every failure is swallowed after a few attempts.
   */
  private async maximizeWindow(record: ProfileRecord): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const channel = await this.host.runtime.connect(
          this.instanceRef(record),
          "cdp",
        );
        if (!channel.webSocket) return;
        await maximizeFirstWindow(channel);
        return;
      } catch {
        await sleep(300);
      }
    }
  }

  /** Probe the engine readiness service until it answers or times out. */
  private async waitReady(
    record: ProfileRecord,
    service: import("@veltab/contract").ServiceName,
  ): Promise<void> {
    const deadline = this.deps.clock.now() + DEFAULTS.waitForMaxTimeoutMs;
    while (this.deps.clock.now() < deadline) {
      const probe = await this.probeEngine(record, service);
      if (probe) return;
      await sleep(500);
    }
    throw new (requireApiError())(
      "DEADLINE_EXCEEDED" as never,
      "browser did not become ready in time",
    );
  }

  private async probeEngine(
    record: ProfileRecord,
    service: import("@veltab/contract").ServiceName,
  ): Promise<string | undefined> {
    try {
      const channel = await this.host.runtime.connect(this.instanceRef(record), service);
      const path = service === "cdp" ? "/json/version" : "/health";
      const response = await channel.fetch(new Request(`http://probe${path}`));
      if (!response.ok) return undefined;
      const body = (await response.json().catch(() => ({}))) as {
        Browser?: string;
        browserVersion?: string;
        version?: string;
      };
      return body.Browser ?? body.browserVersion ?? body.version ?? "unknown";
    } catch {
      return undefined;
    }
  }

  async statuses(): Promise<ProfileStatus[]> {
    const records = await this.deps.repo.list();
    const instances = await this.host.runtime.list({
      labels: { "veltab.managed-by": MANAGED_LABEL },
    });
    const byRef = new Map(instances.map((instance) => [instance.ref, instance]));
    const out: ProfileStatus[] = [];
    for (const record of records) {
      out.push(await this.statusFrom(record, byRef.get(this.instanceRef(record)) ?? null));
    }
    return out;
  }

  async status(id: string): Promise<ProfileStatus> {
    const record = await this.requireRecord(id);
    const instance = await this.host.runtime.inspect(this.instanceRef(record));
    return this.statusFrom(record, instance);
  }

  private async statusFrom(
    record: ProfileRecord,
    instance: import("@veltab/host").Instance | null | undefined,
  ): Promise<ProfileStatus> {
    const running = instance?.running ?? false;
    let ready = false;
    let chromeVersion: string | undefined;
    if (running) {
      const descriptor = engineDescriptor(this.engineOf(record));
      const version = await this.probeEngine(record, descriptor.readinessService);
      if (version) {
        ready = true;
        chromeVersion = version;
      }
    }
    const transition = this.lifecycleTransitions.get(record.id);
    return {
      record,
      exists: instance != null,
      running,
      state: transition ?? (running ? "running" : "stopped"),
      ready,
      chromeVersion,
      startedAt: instance?.startedAt ?? null,
      lease: leaseSnapshot(
        this.leases.entries.get(record.id) ?? emptyLeaseEntry(0),
        this.deps.clock.now(),
      ),
    };
  }

  private async rawStatus(record: ProfileRecord): Promise<{ running: boolean }> {
    const instance = await this.host.runtime.inspect(this.instanceRef(record));
    return { running: instance?.running ?? false };
  }

  async calibrate(id: string): Promise<{ changed: boolean; geo: GeoResult }> {
    const record = await this.requireRecord(id);
    const detected = await this.deps.geo.detect({ proxyUri: record.proxyUri, force: true });
    let changed = false;
    if (detected.timezone && detected.timezone !== record.timezone) {
      record.timezone = detected.timezone;
      changed = true;
    }
    if (detected.language && detected.language !== record.language) {
      record.language = detected.language;
      changed = true;
    }
    if (!changed) return { changed: false, geo: detected };
    record.updatedAt = this.deps.clock.iso();
    await this.deps.repo.update(record);
    const wasRunning = (await this.rawStatus(record)).running;
    if (wasRunning) {
      await this.stop(record.id);
      await this.start(record.id);
    }
    await this.emit("profile-upserted", record.id);
    return { changed: true, geo: detected };
  }

  // ---------------------------------------------------------------
  // Clone / backup / restore

  async clone(id: string, name: string): Promise<ProfileRecord> {
    const source = await this.requireRecord(id);
    const displayName = validateName(name);
    const clash = await this.deps.repo.byName(displayName);
    if (clash) {
      throw new (requireApiError())(
        "ALREADY_EXISTS",
        "profile name already exists",
        "PROFILE_NAME_EXISTS",
      );
    }
    const data = await this.readData(source);
    const now = this.deps.clock.now();
    const clone: ProfileRecord = {
      ...source,
      id: this.deps.clock.randomId(),
      displayName,
      seed: this.randomSeed(),
      extensions: [],
      kasmPassword: this.deps.clock.randomToken(12),
      pinned: undefined,
      resident: undefined,
      createdAt: this.deps.clock.iso(),
      updatedAt: this.deps.clock.iso(),
    };
    void now;
    await this.deps.repo.add(clone);
    // Stage the copied /data for the clone's next start.
    if (this.host.runtime.caps.dataPersistsWhenStopped) {
      const ref = this.instanceRef(clone);
      const createdByCycle = !(await this.instanceExists(ref));
      const token = this.deps.clock.randomToken(24);
      this.snapshotTokens.set(ref, token);
      const descriptor = engineDescriptor(this.engineOf(clone));
      await this.host.runtime.start({
        ref,
        image: descriptor.image(),
        env: guestEnv(this.guestSpec(clone, token)),
        labels: { "veltab.managed-by": MANAGED_LABEL, "veltab.profile": clone.id },
      });
      try {
        const data2 = await this.dataAccess(clone, token);
        await data2.restore(data, { hold: true });
        await data2.skipRestore();
      } finally {
        await this.endDataCycle(ref, createdByCycle);
      }
    } else {
      await this.blobs.put(BLOB_KEYS.data(clone.id), data);
    }
    await this.audit("profile_cloned", { from: source.displayName, to: displayName });
    await this.emit("profile-upserted", clone.id);
    return clone;
  }

  async backup(): Promise<Uint8Array> {
    const records = await this.deps.repo.list();
    const entries: TarEntry[] = [
      {
        name: "manifest.json",
        data: new TextEncoder().encode(
          JSON.stringify(
            { version: 1, createdAt: this.deps.clock.iso(), profiles: records },
            null,
            2,
          ),
        ),
      },
    ];
    for (const record of records) {
      const data = await this.readData(record);
      entries.push({ name: `profiles/${record.id}.tar`, data });
    }
    return tarGz(entries);
  }

  async restore(
    data: Uint8Array,
    opts: { overwrite: boolean },
  ): Promise<{ restored: string[]; skipped: string[] }> {
    const restored: string[] = [];
    const skipped: string[] = [];
    const entries = await untarGz(data);
    const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
    const manifestRaw = byName.get("manifest.json");
    if (!manifestRaw) throw new ValidationError("manifest.json not found in backup");
    const manifest = JSON.parse(new TextDecoder().decode(manifestRaw)) as {
      profiles?: ProfileRecord[];
    };
    for (const mp of manifest.profiles ?? []) {
      validateSeed(mp.seed, false);
      const displayName = validateName(mp.displayName);
      validatePlatform(mp.platform ?? "");
      const engine = (mp.engine ?? "").trim();
      if (engine !== "") validateEngine(engine);
      if (mp.proxyUri) await this.validateProxy(mp.proxyUri);
      if (mp.timezone) mp.timezone = normalizeTimezone(mp.timezone);
      if (mp.language) mp.language = normalizeLanguage(mp.language);
      mp.startUrl = normalizeStartUrl(mp.startUrl ?? "") || null;
      mp.tags = normalizeTags(mp.tags ?? []);
      const existing =
        (await this.deps.repo.get(mp.id)) ?? (await this.deps.repo.byName(displayName));
      if (existing && !opts.overwrite) {
        skipped.push(displayName);
        continue;
      }
      if (existing) await this.remove(existing.id, { deleteData: true });
      await this.deps.repo.add({
        ...mp,
        displayName,
        kasmPassword: mp.kasmPassword || this.deps.clock.randomToken(12),
      });
      const dataTar = byName.get(`profiles/${mp.id}.tar`);
      if (dataTar) await this.stageDataArchive(mp, dataTar);
      restored.push(displayName);
      await this.emit("profile-upserted", mp.id);
    }
    return { restored, skipped };
  }

  /**
   * End a temporary data cycle (archive staging, stopped-profile
   * read): stop the instance the cycle used, and remove it outright
   * when the cycle created it. A cycle instance is only a shell
   * around the profile's stored data; one left behind by the cycle
   * is a dead namesake that shadows the profile's real instance
   * wherever the two carry different refs. An instance that already
   * existed is the profile's own — it is only stopped, never
   * removed. The stored data itself is never touched here.
   */
  private async endDataCycle(ref: string, createdByCycle: boolean): Promise<void> {
    try {
      await this.host.runtime.stop(ref);
    } catch {
      // Cleanup failures must not mask the original error.
    }
    if (!createdByCycle) return;
    try {
      await this.host.runtime.remove(ref, { withData: false });
    } catch {
      // Same: the data lives in the runtime's store, not the shell.
    }
  }

  /** Whether the runtime already has an instance under this ref. */
  private async instanceExists(ref: string): Promise<boolean> {
    return (await this.host.runtime.inspect(ref)) !== null;
  }

  /** Materialize a data archive into a profile (start/stop cycle). */
  private async stageDataArchive(record: ProfileRecord, archive: Uint8Array): Promise<void> {
    if (!this.host.runtime.caps.dataPersistsWhenStopped) {
      await this.blobs.put(BLOB_KEYS.data(record.id), archive);
      return;
    }
    const ref = this.instanceRef(record);
    const createdByCycle = !(await this.instanceExists(ref));
    const token = this.deps.clock.randomToken(24);
    this.snapshotTokens.set(ref, token);
    const descriptor = engineDescriptor(this.engineOf(record));
    await this.host.runtime.start({
      ref,
      image: descriptor.image(),
      env: guestEnv(this.guestSpec(record, token)),
      labels: { "veltab.managed-by": MANAGED_LABEL, "veltab.profile": record.id },
    });
    try {
      const access = await this.dataAccess(record, token);
      await this.withDataReadiness(async () => {
        await access.restore(archive, { hold: true });
        await access.skipRestore();
      });
    } finally {
      await this.endDataCycle(ref, createdByCycle);
    }
  }

  /** Current /data archive via the same semantics as snapshot creation. */
  async readDataArchive(id: string): Promise<Uint8Array> {
    const record = await this.requireRecord(id);
    return this.readData(record);
  }

  /** Stage a data archive into a profile (start/stop cycle). */
  async restoreDataArchive(id: string, archive: Uint8Array): Promise<void> {
    const record = await this.requireRecord(id);
    await this.stageDataArchive(record, archive);
  }

  /** ProfileData handle authenticated with the instance's current token. */
  async dataAccessFor(id: string): Promise<ProfileData> {
    const record = await this.requireRecord(id);
    return this.dataAccess(record);
  }

  noteSnapshotToken(id: string, token: string): void {
    this.snapshotTokens.set(INSTANCE_PREFIX + id, token);
  }

  forgetSnapshotToken(id: string): void {
    this.snapshotTokens.delete(INSTANCE_PREFIX + id);
  }

  snapshotTokenFor(id: string): string | undefined {
    return this.snapshotTokens.get(INSTANCE_PREFIX + id);
  }

  // ---------------------------------------------------------------
  // Snapshots

  async listSnapshots(id: string): Promise<SnapshotEntry[]> {
    const blobs = await this.blobs.list(BLOB_KEYS.snapshotsPrefix(id));
    return blobs
      .map((blob) => ({
        name: blob.key.slice(BLOB_KEYS.snapshotsPrefix(id).length),
        sizeBytes: blob.sizeBytes ?? 0,
        createdAt: blob.metadata?.["createdAt"] ?? "",
      }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  async createSnapshot(id: string, label: string): Promise<string> {
    const record = await this.requireRecord(id);
    const safeLabel = sanitizeLabel(label);
    // UTC stamp keeps name order = age order; the suffix keeps
    // same-millisecond snapshots distinct.
    const suffix = this.deps.clock
      .randomToken(3)
      .replace(/[^a-zA-Z0-9]/g, "")
      .slice(0, 6);
    const name = `${stamp(this.deps.clock.now())}-${safeLabel}-${suffix}.tar`;
    const archive = await this.readData(record);
    await this.blobs.put(BLOB_KEYS.snapshot(id, name), archive, {
      createdAt: this.deps.clock.iso(),
      label: safeLabel,
    });
    await this.pruneSnapshots(record);
    await this.audit("snapshot_created", { profile: record.displayName, name });
    return name;
  }

  /** Cap + prune (contract DEFAULTS.maxSnapshotsPerProfile), audited. */
  private async pruneSnapshots(record: ProfileRecord): Promise<void> {
    let snapshots = await this.listSnapshots(record.id);
    while (snapshots.length > DEFAULTS.maxSnapshotsPerProfile) {
      const oldest = snapshots.shift()!;
      await this.deleteSnapshot(record.id, oldest.name);
      await this.audit("snapshot_prune", {
        profile: record.displayName,
        name: oldest.name,
        limit: DEFAULTS.maxSnapshotsPerProfile,
      });
    }
  }

  /** Keep only the newest KEEP_SCHEDULED_SNAPSHOTS scheduled snapshots. */
  private async pruneScheduledSnapshots(id: string): Promise<void> {
    // listSnapshots sorts by name; the stamp prefix keeps name
    // order = age order, so the scheduled tail is the newest.
    const scheduled = (await this.listSnapshots(id)).filter((snapshot) =>
      snapshot.name.includes("-scheduled-"),
    );
    while (scheduled.length > KEEP_SCHEDULED_SNAPSHOTS) {
      const oldest = scheduled.shift()!;
      await this.deleteSnapshot(id, oldest.name);
    }
  }

  async restoreSnapshot(id: string, name: string): Promise<void> {
    const record = await this.requireRecord(id);
    const archive = await this.blobs.get(BLOB_KEYS.snapshot(id, sanitizeSnapshotName(name)));
    if (!archive) {
      throw new (requireApiError())("NOT_FOUND", "snapshot not found", "SNAPSHOT_DATA_MISSING");
    }
    const wasRunning = (await this.rawStatus(record)).running;
    if (wasRunning) await this.stop(record.id);
    await this.stageDataArchive(record, archive);
    if (wasRunning) await this.start(record.id);
    await this.audit("snapshot_restored", { profile: record.displayName, name });
  }

  async deleteSnapshot(id: string, name: string): Promise<void> {
    await this.blobs.delete(BLOB_KEYS.snapshot(id, sanitizeSnapshotName(name)));
  }

  // ---------------------------------------------------------------
  // Extensions

  async listExtensions(id: string): Promise<string[]> {
    const record = await this.requireRecord(id);
    return record.extensions;
  }

  async installExtension(id: string, zipData: Uint8Array): Promise<string> {
    const record = await this.requireRecord(id);
    const plan = await planExtensionInstall(zipData);
    // Stage the zip first: it survives restarts on ephemeral runtimes.
    await this.blobs.put(BLOB_KEYS.extension(record.id, plan.name), zipData);
    const ref = this.instanceRef(record);
    const running = (await this.rawStatus(record)).running;
    if (running || this.host.runtime.caps.dataPersistsWhenStopped) {
      const data = await this.dataAccess(record, this.snapshotTokens.get(ref));
      await data.installExtension(plan.name, zipData);
    }
    if (!record.extensions.includes(plan.name)) {
      record.extensions = [...record.extensions, plan.name];
      record.updatedAt = this.deps.clock.iso();
      await this.deps.repo.update(record);
    }
    await this.audit("extension_installed", { profile: record.displayName, name: plan.name });
    return plan.name;
  }

  /** Stage staged extension zips into a fresh instance (restore path). */
  private async stageExtensions(record: ProfileRecord, data: ProfileData): Promise<void> {
    for (const name of record.extensions) {
      const zip = await this.blobs.get(BLOB_KEYS.extension(record.id, name));
      if (!zip) continue;
      await data.installExtension(name, zip);
    }
  }

  async removeExtension(id: string, name: string): Promise<void> {
    const record = await this.requireRecord(id);
    if (!isValidExtensionName(name)) {
      throw new ValidationError(`invalid extension name ${JSON.stringify(name)}`);
    }
    const running = (await this.rawStatus(record)).running;
    if (running) {
      const data = await this.dataAccess(record, this.snapshotTokens.get(this.instanceRef(record)));
      await data.removeExtension(name);
    }
    await this.blobs.delete(BLOB_KEYS.extension(record.id, name));
    record.extensions = record.extensions.filter((existing) => existing !== name);
    record.updatedAt = this.deps.clock.iso();
    await this.deps.repo.update(record);
    await this.audit("extension_removed", { profile: record.displayName, name });
  }

  // ---------------------------------------------------------------
  // Data-plane reads (logs / disk / clean-cache)

  async logs(id: string): Promise<string> {
    const record = await this.requireRecord(id);
    if (!(await this.rawStatus(record)).running) return "";
    const data = await this.dataAccess(record, this.snapshotTokens.get(this.instanceRef(record)));
    return data.logs();
  }

  async diskUsage(id: string): Promise<{ totalMb: number; cacheMb: number }> {
    const record = await this.requireRecord(id);
    if (!(await this.rawStatus(record)).running) return { totalMb: 0, cacheMb: 0 };
    const data = await this.dataAccess(record, this.snapshotTokens.get(this.instanceRef(record)));
    return data.diskUsage();
  }

  async cleanCache(id: string): Promise<{ ok: boolean; freedBytes?: number }> {
    const record = await this.requireRecord(id);
    if (!(await this.rawStatus(record)).running) return { ok: false };
    const data = await this.dataAccess(record, this.snapshotTokens.get(this.instanceRef(record)));
    return data.cleanCache();
  }

  // ---------------------------------------------------------------
  // Lease + watchdog

  /** Lease operations addressed by profile id (holder set by caller). */
  get lease(): LeaseOps {
    const manager = this.leases;
    return {
      acquire: (id, holder, force) => manager.tryAcquire(id, holder, force),
      heartbeat: (id, holder) => manager.heartbeat(id, holder),
      release: (id, holder, force) => manager.release(id, holder, force),
      watch: (id, watcher) => manager.watch(id, watcher),
      viewerJoined: (id) => manager.viewerJoined(id),
      viewerLeft: (id) => manager.viewerLeft(id),
      cdpJoined: (id) => manager.cdpJoined(id),
      cdpLeft: (id) => manager.cdpLeft(id),
      snapshot: (id) => manager.state(id),
    };
  }

  private async deleteBlobs(prefix: string): Promise<void> {
    for (const blob of await this.blobs.list(prefix)) {
      await this.blobs.delete(blob.key);
    }
  }

  /**
   * One watchdog tick: idle stop, health restart, rolling
   * snapshots — decisions from the shared policy, scheduled by the
   * edition (timers here, alarms in the cloud).
   */
  async tick(): Promise<void> {
    const statuses = await this.statuses();
    for (const status of statuses) {
      const { record } = status;
      if (status.running) {
        const action = evaluateSessionPolicy(
          {
            healthy: status.ready,
            lastActivityAt: this.leases.entries.get(record.id)?.lastActivityAt ?? null,
            lastSnapshotAt: this.lastSnapshotAt.get(record.id) ?? null,
          },
          {
            now: this.deps.clock.now(),
            idleStopMinutes: record.idleStopMinutes ?? this.deps.defaultIdleStopMinutes,
            rollingSnapshotMinutes: !this.host.runtime.caps.dataPersistsWhenStopped ? 10 : 0,
          },
        );
        if (action.kind === "idle-stop") {
          await this.stop(record.id);
          await this.audit("profile_idle_stopped", { profile: record.displayName });
        } else if (action.kind === "health-restart") {
          await this.stop(record.id);
          await this.start(record.id);
          await this.audit("profile_health_restarted", { profile: record.displayName });
        } else if (action.kind === "rolling-snapshot") {
          const data = await this.dataAccess(
            record,
            this.snapshotTokens.get(this.instanceRef(record)),
          );
          await this.blobs.put(BLOB_KEYS.data(record.id), await data.readAll());
          this.lastSnapshotAt.set(record.id, this.deps.clock.now());
        }
      }
    }
    // Scheduled snapshots: a profile with autoSnapshotHours > 0 is
    // due when its last scheduled snapshot (or its creation) is at
    // least the interval ago. Running and stopped profiles alike —
    // a snapshot is a data archive, not a runtime operation (the
    // cloud worker's scheduled-snapshots semantics).
    for (const record of await this.deps.repo.list()) {
      const hours = record.autoSnapshotHours ?? 0;
      if (hours <= 0) continue;
      const last = Date.parse(record.lastAutoSnapshotAt ?? record.createdAt);
      if (Number.isFinite(last) && this.deps.clock.now() - last < hours * 3_600_000) {
        continue;
      }
      try {
        await this.createSnapshot(record.id, "scheduled");
        record.lastAutoSnapshotAt = this.deps.clock.iso();
        await this.deps.repo.update(record);
        await this.pruneScheduledSnapshots(record.id);
      } catch {
        // Best-effort like the rest of the tick; retried next tick.
      }
    }
    // Orphan sweep: instances whose profile no longer exists.
    const instances = await this.host.runtime.list({
      labels: { "veltab.managed-by": MANAGED_LABEL },
    });
    for (const instance of instances) {
      const profileId = instance.labels["veltab.profile"];
      if (profileId && !(await this.deps.repo.get(profileId))) {
        await this.host.runtime.remove(instance.ref);
        await this.audit("orphan_instance_removed", { ref: instance.ref });
      }
    }
  }

  runTicks(): () => void {
    const interval = this.deps.tickIntervalMs ?? 60_000;
    const timer = setInterval(() => {
      void this.tick().catch(() => {
        // Ticks are best-effort; the next one retries.
      });
    }, interval);
    return () => clearInterval(timer);
  }
}

// (no post-class facade; `lease` is a getter on the class)

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stamp(now: number): string {
  const date = new Date(now);
  return date.toISOString().replace(/[:.]/g, "-").replace(/Z$/, "Z");
}

function sanitizeLabel(label: string): string {
  const safe = (label || "manual").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40);
  return safe.replace(/^[-_]+|[-_]+$/g, "") || "manual";
}

function sanitizeSnapshotName(name: string): string {
  // Names are server-stamped; a client-supplied name never escapes
  // the blob key namespace.
  return name
    .split("/")
    .pop()!
    .replace(/[^a-zA-Z0-9._-]/g, "-");
}

/** Late-bound ApiError import to keep the browser package gateway-free. */
function requireApiError(): new (status: string, message: string, reason?: string) => Error {
  // The gateway maps domain errors to AIP-193; the domain throws
  // typed errors only.
  return DomainFailure;
}

/** A domain failure carrying an AIP status name + machine reason. */
export class DomainFailure extends Error {
  constructor(
    readonly status: string,
    message: string,
    readonly reason?: string,
  ) {
    super(message);
    this.name = "DomainFailure";
  }
}

export type { LeaseSnapshot };
