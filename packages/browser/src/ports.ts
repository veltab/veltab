/**
 * The ports the BrowserService depends on. Everything
 * infrastructure-shaped is one of these; editions provide the
 * implementations and the composition root wires them. No DI
 * framework — plain constructor arguments.
 */

import type { BrowserHost } from "@veltab/host";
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

/** Append-only audit sink (JSONL self-hosted, D1 cloud). */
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
  engine?: string;
  platform?: string;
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
  allowPrivateProxy?: boolean;
}

/**
 * The runtime-blind profile service. The full lifecycle port
 * (create/start/stop/clone/snapshots/backup/lease/watchdog) lands
 * with the S2 domain port; the port surface below is final.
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
        | "tags"
        | "startUrl"
        | "platform"
        | "cameraPassthrough"
        | "idleStopMinutes"
        | "pinned"
        | "resident"
      >
    >,
  ): Promise<ProfileRecord>;
  remove(id: string, opts?: { deleteData?: boolean }): Promise<void>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
}

export type { ProfilePlatform };
