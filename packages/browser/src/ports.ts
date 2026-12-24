/**
 * The ports the BrowserService depends on. Everything
 * infrastructure-shaped is one of these; editions provide the
 * implementations and the composition root wires them. No DI
 * framework — plain constructor arguments.
 */

import type { BrowserHost, ProfileData } from "@veltab/host";
import type { LeaseManager, LeaseSnapshot } from "./lease";
import type { ProfileRecord, ProfilePlatform } from "./model";

/** Persistence for profile records. */
export interface ProfileRepo {
  add(profile: ProfileRecord): Promise<void>;
  get(id: string): Promise<ProfileRecord | null>;
  /** All records; callers filter/paginate. */
  list(): Promise<ProfileRecord[]>;
  update(profile: ProfileRecord): Promise<void>;
  remove(id: string): Promise<void>;
  /** By display name (unique per instance/account). */
  byName(name: string): Promise<ProfileRecord | null>;
}

/** Exit-IP geo probe, optionally through a proxy. */
export interface GeoProbe {
  detect(input: {
    proxyUri: string | null;
    force?: boolean;
  }): Promise<GeoResult>;
  /** Throws on unsupported schemes or private targets (SSRF guard). */
  assertProxyAllowed(proxyUri: string, allowPrivate: boolean): Promise<void>;
}

export interface GeoResult {
  ip?: string;
  country?: string;
  city?: string;
  timezone?: string;
  language?: string;
}

/** Append-only audit sink (JSONL in the self-hosted edition). */
export interface AuditLog {
  record(entry: {
    at: string;
    actor: string;
    action: string;
    detail?: string | null;
  }): Promise<void>;
  recent(limit: number): Promise<
    { at: string; actor: string; action: string; detail?: string | null }[]
  >;
}

/** Account-level change events (drives the console's live view). */
export type DomainEvent =
  | { type: "profile-upserted"; profileId: string }
  | { type: "profile-removed"; profileId: string };

export interface EventBus {
  publish(event: DomainEvent): void;
  subscribe(listener: (event: DomainEvent) => void): () => void;
}

/** Wall clock + ids, injectable for tests. */
export interface Clock {
  now(): number;
  iso(): string;
  randomId(): string;
  randomToken(bytes: number): string;
}

/** Periodic scheduler (timers self-hosted, alarms in the cloud). */
export interface Scheduler {
  /** Run `tick` every `intervalMs` until canceled. */
  every(intervalMs: number, tick: () => Promise<void>): () => void;
}

export interface NewProfileInput {
  displayName: string;
  timezone: string;
  language: string;
  /** "auto" sentinels trigger exit-IP detection via the GeoProbe. */
  proxyUri?: string | null;
  /** Proxy-library entry the new profile is bound to, when the gateway resolved one. */
  proxyId?: string | null;
  engine?: string;
  platform?: string;
  screen?: string;
  tags?: string[];
  startUrl?: string | null;
  cameraPassthrough?: boolean;
  seed?: number;
  start?: boolean;
}

export interface BrowserServiceDeps {
  host: BrowserHost;
  repo: ProfileRepo;
  geo: GeoProbe;
  audit: AuditLog;
  events?: EventBus;
  clock: Clock;
  /** Default engine when a create omits it (edition default). */
  defaultEngine: import("@veltab/contract").EngineId;
  /** Platform idle-stop default when a record leaves it null. */
  defaultIdleStopMinutes: number;
  /** Idle auto-stop tick interval for the built-in scheduler loop. */
  tickIntervalMs?: number;
  allowPrivateProxy?: boolean;
}

/** Live status of one profile: record + runtime facts. */
export interface ProfileStatus {
  record: ProfileRecord;
  exists: boolean;
  running: boolean;
  /**
   * Wire lifecycle state (the contract's ProfileState): the
   * transitional "starting"/"stopping" while a start/stop the
   * service is performing is in flight, otherwise "running" or
   * "stopped" from the runtime's own report.
   */
  state: import("@veltab/contract").ProfileState;
  /** Control channel actually reachable, with its version. */
  ready: boolean;
  chromeVersion?: string;
  startedAt?: string | null;
  lease: import("./lease").LeaseSnapshot;
}

/** One stored profile snapshot (a data archive with a name). */
export interface SnapshotEntry {
  name: string;
  sizeBytes: number;
  createdAt: string;
}

/**
 * The runtime-blind profile service: the whole domain surface both
 * editions expose over /v1 (plus the internal ops the gateway
 * proxies). Constructed with plain ports; no DI framework.
 */
export interface BrowserService {
  create(input: NewProfileInput): Promise<ProfileRecord>;
  get(id: string): Promise<ProfileRecord | null>;
  list(): Promise<ProfileRecord[]>;
  update(
    id: string,
    patch: Partial<
      Pick<
        ProfileRecord,
        | "displayName"
        | "timezone"
        | "language"
        | "proxyUri"
        | "proxyId"
        | "tags"
        | "startUrl"
        | "platform"
        | "screenOverride"
        | "cameraPassthrough"
        | "idleStopMinutes"
        | "autoSnapshotHours"
        | "pinned"
        | "resident"
      >
    >,
  ): Promise<ProfileRecord>;
  remove(id: string, opts?: { deleteData?: boolean }): Promise<void>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  /** Live statuses for every profile (one runtime listing + probes). */
  statuses(): Promise<ProfileStatus[]>;
  status(id: string): Promise<ProfileStatus>;
  /** Re-detect timezone/language from the exit IP; restarts when changed. */
  calibrate(id: string): Promise<{ changed: boolean; geo: GeoResult }>;

  /** Clone login state into a new profile with a fresh seed. */
  clone(id: string, name: string): Promise<ProfileRecord>;
  /** Whole-account backup archive (tar.gz; encryption is an edition concern). */
  backup(): Promise<Uint8Array>;
  restore(
    data: Uint8Array,
    opts: { overwrite: boolean },
  ): Promise<{ restored: string[]; skipped: string[] }>;

  listSnapshots(id: string): Promise<SnapshotEntry[]>;
  createSnapshot(id: string, label: string): Promise<string>;
  restoreSnapshot(id: string, name: string): Promise<void>;
  deleteSnapshot(id: string, name: string): Promise<void>;
  /** Current /data archive, read through the token-aware data path. */
  readDataArchive(id: string): Promise<Uint8Array>;
  /** Stage a /data archive into a profile (start/stop cycle as needed). */
  restoreDataArchive(id: string, archive: Uint8Array): Promise<void>;
  /** A ProfileData handle carrying the instance's current sidecar token. */
  dataAccessFor(id: string): Promise<ProfileData>;
  /**
   * Register the sidecar token of a profile's current instance for
   * externally started runtimes (the NodeLink instance.start path).
   */
  noteSnapshotToken(id: string, token: string): void;
  /** Clear the registered sidecar token when an instance stops. */
  forgetSnapshotToken(id: string): void;
  /** Current sidecar token for a profile, when one is registered. */
  snapshotTokenFor(id: string): string | undefined;

  listExtensions(id: string): Promise<string[]>;
  installExtension(id: string, zipData: Uint8Array): Promise<string>;
  removeExtension(id: string, name: string): Promise<void>;

  /** Tail of browser logs; "" when the instance is not readable. */
  logs(id: string): Promise<string>;
  /** /data disk usage; zeros when the instance is not readable. */
  diskUsage(id: string): Promise<{ totalMb: number; cacheMb: number }>;
  /** Delete browser cache dirs; {ok:false} when not readable. */
  cleanCache(id: string): Promise<{ ok: boolean; freedBytes?: number }>;

  /** Lease/presence operations (gateway proxies these per caller). */
  lease: LeaseOps;
  /** The in-memory lease manager (self-hosted wiring). */
  readonly leases: LeaseManager;
  /** Run one watchdog tick (idle stop, health restart, rolling snapshots). */
  tick(): Promise<void>;
  /** Start the built-in periodic tick loop; returns its canceler. */
  runTicks(): () => void;
}

/** Lease operations addressed by profile id (holder set by the caller). */
export interface LeaseOps {
  acquire(id: string, holder: string, force: boolean): { holder: string; acquired: boolean };
  heartbeat(id: string, holder: string): void;
  release(id: string, holder: string, force: boolean): void;
  watch(id: string, watcher: string): void;
  viewerJoined(id: string): void;
  viewerLeft(id: string): void;
  cdpJoined(id: string): void;
  cdpLeft(id: string): void;
  snapshot(id: string): LeaseSnapshot;
}

export type { ProfilePlatform };
