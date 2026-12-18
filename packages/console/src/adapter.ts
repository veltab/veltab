/**
 * Browser data adapter (@veltab/console): the single contract the
 * shared browser list / detail / create components run against.
 * Each edition implements it over its own API (open-source /api/*,
 * Cloud /api/v1/*) and declares what it supports via capabilities;
 * the UI gates on capabilities, never on edition checks.
 */

export type BrowserState =
  | "running"
  | "starting"
  | "stopped"
  | "failed"
  | "unknown";

export type BrowserController = "idle" | "automation" | "human" | "unknown";

export interface BrowserLease {
  holderType: "human" | "automation" | "unknown";
  /** Display label for the holder, when the edition exposes one. */
  holder?: string | null;
  /**
   * True when the holder is the current caller themself (e.g. the
   * same account controlling from another window/tab), false when
   * a different identity holds the lease. Undefined when the
   * edition cannot tell — callers must not guess "other" from it.
   * Holder ids themselves stay private; this is the only
   * self/other signal the API exposes.
   */
  heldBySelf?: boolean;
  expiresAt?: string | null;
}

export interface BrowserConnection {
  cdpEndpoint?: string | null;
  /** Playwright (Juggler) endpoint; cloud supplies it for camoucat profiles only. */
  playwrightEndpoint?: string | null;
  mcpEndpoint?: string | null;
}

/** Normalized profile both editions map their API rows onto. */
export interface BrowserProfile {
  id: string;
  displayName: string;
  state: BrowserState;
  controller: BrowserController;
  seed?: number | string | null;
  timezone: string;
  language: string;
  /** True when timezone follows the exit IP automatically (form shows "auto"). */
  timezoneAuto?: boolean;
  /** True when language follows the exit IP automatically (form shows "auto"). */
  languageAuto?: boolean;
  /** host:port only, never credentials. */
  proxyHost?: string | null;
  hasProxy?: boolean;
  /** Masked proxy URI for the settings form; never send it back. */
  proxyUriMasked?: string | null;
  tags: string[];
  startUrl?: string | null;
  platform?: string | null;
  /** e.g. "1920x1080". */
  screen?: string | null;
  chromeVersion?: string | null;
  /** Engine brand for read-only display on the detail page. */
  engine?: "camoucat" | "clearcote" | "adryfish" | null;
  region?: string | null;
  backend?: string | null;
  nodeId?: string | null;
  idleStopMinutes?: number | null;
  autoSnapshotHours?: number | null;
  /**
   * Resident profile (pricing v3, Cloud only): occupies one of
   * the account's resident slots, does not idle-stop, and its
   * active time is not deducted from the plan's hour pool.
   * Undefined on editions without resident slots.
   */
  resident?: boolean;
  /** Cloud only: user pin marker (pinned profiles sort first). */
  pinned?: boolean;
  /**
   * Camera passthrough: when true the browser launches with a
   * fake camera device the player can feed from this device's
   * camera. Undefined on editions without the setting.
   */
  cameraPassthrough?: boolean;
  createdAt?: string | null;
  /**
   * Start time of the current running session as an ISO string;
   * null or omitted when not running / unknown. List runtime
   * duration is computed from this.
   */
  startedAt?: string | null;
  viewerCount?: number | null;
  lease?: BrowserLease | null;
  connection?: BrowserConnection | null;
  /** Screenshot/CDP actually reachable (open-source list signal). */
  cdpReady?: boolean;
}

export interface BrowserCapabilities {
  /** Placement on self-hosted nodes (create dialog node picker). */
  nodes?: boolean;
  /** Move a browser between cloud and node backends. */
  migrate?: boolean;
  /** Platform (Windows/macOS/Linux) + screen size fields. */
  platformScreen?: boolean;
  /** Platform selection only, without screen size (screen stays gated on platformScreen). */
  platform?: boolean;
  /** Proxy may be edited while running; the change applies at the next start. */
  proxyWhileRunning?: boolean;
  /** Idle-stop + auto-snapshot fields. */
  idleAutoSnapshot?: boolean;
  /** Role-based gating (viewer read-only) applies. */
  roles?: boolean;
  /** Whole-account backup export/import. */
  backup?: boolean;
  /** Plan quota summary on the list page. */
  quota?: boolean;
  /** list() honors query/state server-side. */
  serverSearch?: boolean;
  /** list() honors pageToken and returns nextPageToken. */
  pagination?: boolean;
  /** Adapter implements listAudit (shared AuditPage). */
  audit?: boolean;
  /** Adapter supports cleanCache action (default true when omitted). */
  cleanCache?: boolean;
  /**
   * Adapter supports marking profiles resident via
   * update(id, { resident }) (default false when omitted:
   * self-hosted has no plan resident slots).
   */
  resident?: boolean;
  /**
   * Adapter supports pinning profiles to the top of the list and
   * detail rail via update(id, { pinned }) (default false when
   * omitted: self-hosted does not persist pinned state yet).
   */
  pin?: boolean;
  /**
   * Adapter exposes the account credential vault (ADR-0030,
   * Cloud only): the detail page lists entries linked to the
   * browser and can copy a password via a reveal call. Default
   * false when omitted: self-hosted has no vault.
   */
  vault?: boolean;
  /**
   * Adapter supports the cameraPassthrough profile setting and
   * the player's camera channel (default false when omitted).
   */
  cameraPassthrough?: boolean;
}

/** One vault entry as the detail page may show it — never a password. */
export interface VaultEntrySummary {
  id: string;
  site: string;
  username: string;
  /** How the agent may use this credential (Cloud exposes it; optional). */
  agentPermission?: "auto" | "ask" | null;
}

export interface BrowserListParams {
  query?: string;
  state?: "running" | "stopped";
  pageToken?: string;
  pageSize?: number;
  /**
   * Version the consumer already holds from a previous list
   * result (see BrowserListResult.version). When the adapter can
   * prove nothing changed since that version it may answer with
   * notModified instead of the full list. Optional: adapters that
   * ignore it simply return the full list (graceful downgrade).
   */
  knownVersion?: string;
}

export interface BrowserListResult {
  profiles: BrowserProfile[];
  totalSize?: number;
  nextPageToken?: string | null;
  /**
   * Opaque version of this list result. Consumers pass it back as
   * knownVersion on the next list call to enable a conditional
   * (not-modified) response. Optional: adapters that omit it never
   * get a knownVersion from consumers.
   */
  version?: string;
  /**
   * True when the list is unchanged since the caller's
   * knownVersion: profiles may then be empty and consumers must
   * keep the data they already hold.
   */
  notModified?: boolean;
}

/** Fingerprint engine ids, mirroring the @veltab/contract catalog. */
export type ProfileEngineId = "camoucat" | "clearcote" | "adryfish";

export interface CreateBrowserInput {
  displayName: string;
  timezone: string;
  language: string;
  proxyUri?: string;
  tags: string[];
  startUrl?: string;
  startImmediately: boolean;
  platform?: string;
  screen?: string;
  /** "containers" for cloud placement, "node" with nodeId. */
  backend?: string;
  nodeId?: string;
  /** Only sent when the cameraPassthrough capability is on. */
  cameraPassthrough?: boolean;
  /**
   * Engine chosen at creation (ADR-0027). Only sent when the
   * user's pick differs from what the server would choose on its
   * own (platform default, re-pinned to the node's engines); an
   * omitted field keeps the server-side default/re-pin behavior.
   */
  engine?: ProfileEngineId;
}

/**
 * Partial update. proxyUri is three-state: undefined leaves the
 * proxy unchanged, null clears it, a string replaces it. The masked
 * value from BrowserProfile.proxyUriMasked must never be sent back.
 */
export interface UpdateBrowserInput {
  displayName?: string;
  timezone?: string;
  language?: string;
  proxyUri?: string | null;
  tags?: string[];
  startUrl?: string | null;
  platform?: string;
  screen?: string;
  idleStopMinutes?: number | null;
  autoSnapshotHours?: number | null;
  /** Only sent when the resident capability is on. */
  resident?: boolean;
  /** Only sent when the pin capability is on. */
  pinned?: boolean;
  /** Only sent when the cameraPassthrough capability is on. */
  cameraPassthrough?: boolean;
}

export interface BatchResult {
  results: { id: string; ok: boolean; error?: string }[];
}

export interface BrowserSnapshot {
  id: string;
  label?: string | null;
  kind?: string | null;
  sizeBytes?: number | null;
  createdAt?: string | null;
}

export interface ProxyCheckResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
  geo?: {
    ip?: string;
    country?: string;
    city?: string;
    timezone?: string;
    lang?: string;
  };
}

export interface SelfcheckItem {
  name: string;
  status: string;
  detail: string;
}

export interface BrowserNode {
  id: string;
  displayName: string;
  healthy: boolean;
  disabled?: boolean;
  runningProfiles: number;
  capacityProfiles: number;
  /** Region label reported by the control plane, when known. */
  region?: string | null;
  /**
   * The account's priority node (cloud access lists, ADR-0035):
   * sorts first in the picker and is the default placement.
   */
  priority?: boolean;
  /**
   * Engines the node can run, as reported by the control plane
   * (cloud ADR-0042). Absent when the host does not report them;
   * a single entry means every browser placed here runs that
   * engine (cloud ADR-0048).
   */
  supportedEngines?: Array<"camoucat" | "clearcote" | "adryfish">;
}

/** One audit-log row, normalized across editions. */
export interface AuditEntry {
  /** Cloud rows carry an id; open-source rows may omit it. */
  id?: string;
  at: string;
  actor: string;
  action: string;
  /** Free-form detail (Cloud: profile id; OSS: JSON of extra fields). */
  detail?: string | null;
}

export interface UsageSummary {
  profileCount: number;
  profileLimit?: number | null;
  runningCount: number;
  concurrentLimit?: number | null;
  activeHours: number;
  activeHoursLimit?: number | null;
}

export interface BackupResult {
  restored: number;
  skipped: number;
}

/**
 * One remote-viewing session: pageUrl is the KasmVNC client page
 * the embedded player frames inside its own shell (wsUrl is the
 * WebSocket endpoint that page connects to), mode is the mode the
 * server actually granted (a viewer role asking for control gets
 * watch). qualityTier / clearQualityEntitled are optional and
 * back-compatible: qualityTier is the server-side KasmVNC quality
 * cap in force ("smooth" caps quality/frame rate on the server and
 * cannot be raised by any client setting), clearQualityEntitled
 * tells the player whether its clear option is unlocked. Adapters
 * that omit both are treated as clear-entitled.
 */
export interface RemoteSession {
  wsUrl: string;
  pageUrl: string;
  mode: "watch" | "control";
  qualityTier?: "smooth" | "clear";
  clearQualityEntitled?: boolean;
  /**
   * Camera passthrough for this session's profile (server-issued
   * with the session, so the player shows its camera toggle only
   * when the profile enabled it). cameraWsUrl is the gateway
   * camera channel the player pushes captured frames to; it
   * carries the same session token as wsUrl.
   */
  cameraPassthrough?: boolean;
  cameraWsUrl?: string | null;
}

import type { ConsoleEvent } from "./browser-shared";

export interface BrowserAdapter {
  capabilities: BrowserCapabilities;
  /**
   * Optional account-level event stream: subscribe to profile
   * state/controller/lease changes for the whole account (one
   * aggregated stream, not one per profile) and get an
   * unsubscribe function back. Editions without a push channel
   * (the open-source single-machine backend) simply omit this
   * method; consumers then keep their ≥120s fallback poll (see
   * useAccountEvents / FALLBACK_POLL_INTERVAL_MS in
   * browser-shared) and behave no worse than polling alone.
   */
  subscribeEvents?: (
    cb: (e: ConsoleEvent) => void,
  ) => () => void;
  list(params?: BrowserListParams): Promise<BrowserListResult>;
  get(id: string): Promise<BrowserProfile>;
  create(input: CreateBrowserInput): Promise<unknown>;
  update(id: string, input: UpdateBrowserInput): Promise<unknown>;
  start(id: string): Promise<unknown>;
  stop(id: string): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  /** ids omitted = every browser (stop-all). */
  batch(
    action: "start" | "stop" | "delete",
    ids?: string[],
  ): Promise<BatchResult>;
  clone(id: string, name?: string): Promise<unknown>;
  /** Screenshot URL for a running browser, or null when unavailable. */
  screenshotUrl(id: string, tick: number): string | null;
  remoteUrl(
    id: string,
    mode: "watch" | "control",
  ): Promise<{ url: string }>;
  /** Session for the embedded player; remoteUrl stays for pop-out. */
  remoteSession(
    id: string,
    mode: "watch" | "control",
  ): Promise<RemoteSession>;
  lease(
    id: string,
    action: "acquire" | "release" | "heartbeat" | "watch",
    force?: boolean,
    /**
     * Per-player-instance watcher id for "watch" heartbeats: each
     * open player (window/tab) registers as its own watcher so the
     * viewer count and per-watcher watch metering count real
     * streams, not one collapsed entry per account. Ignored by
     * editions whose watcher registry is connection-tracked.
     */
    watcherId?: string,
  ): Promise<unknown>;
  proxyCheck(id: string): Promise<ProxyCheckResult>;
  calibrate(
    id: string,
  ): Promise<{ changed: boolean; geo?: ProxyCheckResult["geo"] }>;
  selfcheck(id: string): Promise<{ checks: SelfcheckItem[] }>;
  listSnapshots(id: string): Promise<BrowserSnapshot[]>;
  createSnapshot(id: string, label: string): Promise<unknown>;
  restoreSnapshot(id: string, snapshotId: string): Promise<unknown>;
  deleteSnapshot(id: string, snapshotId: string): Promise<unknown>;
  listExtensions(id: string): Promise<string[]>;
  installExtension(id: string, file: File): Promise<unknown>;
  removeExtension(id: string, name: string): Promise<unknown>;
  logs(id: string): Promise<string>;
  disk(id: string): Promise<{ totalMb: number; cacheMb: number }>;
  cleanCache(id: string): Promise<unknown>;
  listAudit?(pageToken?: string): Promise<{
    entries: AuditEntry[];
    nextPageToken?: string;
  }>;
  listNodes?(): Promise<BrowserNode[]>;
  /**
   * The platform's current default engine (ADR-0027): the create
   * dialog pre-selects it and treats an unchanged pick as "no
   * explicit engine". Editions without a platform-settings concept
   * omit this; the dialog then falls back to the contract
   * catalog's primary engine.
   */
  platformDefaultEngine?(): Promise<ProfileEngineId>;
  /** Vault entries linked to one browser (capability: vault). */
  listVaultEntries?(profileId: string): Promise<VaultEntrySummary[]>;
  /**
   * Reveals one vault entry's password for a copy action. Every
   * call is audit-logged server-side; never cache the result.
   */
  revealVaultPassword?(entryId: string): Promise<string>;
  migrate?(id: string, target: "node" | "containers"): Promise<unknown>;
  usage?(): Promise<UsageSummary>;
  backup?: {
    export(password: string): Promise<Blob | void>;
    import(
      file: File,
      password: string,
      overwrite: boolean,
    ): Promise<BackupResult>;
  };
}
