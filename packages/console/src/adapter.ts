/**
 * Browser data adapter (@veltab/console): the single contract the
 * shared browser list / detail / create components run against.
 * Each edition implements it over its own API (open-source local
 * server, Cloud /v1) and declares what it supports via
 * capabilities; the UI gates on capabilities, never on edition
 * checks.
 */

import type {
  EngineId,
  PlacementRegion,
  StreamEventInput,
} from "@veltab/contract";

export type { StreamEventInput };

export type BrowserState = "running" | "starting" | "stopped" | "stopping" | "failed" | "unknown";

/**
 * Stop reasons that mean "stopped by the hours quota" rather than
 * by the user: the included hours and hour packs ran out
 * ("active_hours_limit") or opted-in overage hit its spend cap
 * ("overage_cap"). Editions without billing never set them.
 */
export type QuotaStopReason = "active_hours_limit" | "overage_cap";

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
  /** Playwright (Juggler) endpoint; cloud supplies it for firefox profiles only. */
  playwrightEndpoint?: string | null;
  mcpEndpoint?: string | null;
}

/** Normalized profile both editions map their API rows onto. */
export interface BrowserProfile {
  id: string;
  displayName: string;
  state: BrowserState;
  /**
   * Why this browser last stopped, as recorded by the backend
   * (Cloud Durable Object). Quota stops carry a QuotaStopReason;
   * other values are edition-specific. Undefined/null when the
   * stop was manual or unrecorded — surfaces must not guess a
   * reason from its absence.
   */
  stopReason?: string | null;
  /**
   * The most recent start failure recorded by the backend, when
   * it records one (Cloud, from the runtime's segment timings):
   * the failing stage and the recorded error. Undefined/null
   * when no start failure is recorded — surfaces must not guess
   * a reason from its absence.
   */
  startFailure?: {
    stage: string;
    message: string;
    at: string | null;
  } | null;
  /**
   * Live progress of an in-flight start, when the backend
   * tracks it (Cloud): dispatch moment, current pipeline
   * stage, the path the start is taking, and the usual
   * duration range from recent real starts. Undefined/null
   * when no start is in flight or the edition does not track
   * progress — surfaces fall back to the plain starting label.
   */
  startProgress?: {
    dispatchedAt: string | null;
    stage: "sidecar" | "restore" | "extensions" | "browser" | null;
    stageAt: string | null;
    path: "snapshot" | "image" | null;
    estimate: { lowSeconds: number; highSeconds: number };
  } | null;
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
  /** Bound proxy-library entry id; null/undefined = direct fill-in or none. */
  proxyId?: string | null;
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
  engine?: EngineId | null;
  region?: string | null;
  /**
   * Cloud only: placement region chosen at creation (contract
   * PLACEMENT_REGIONS); null/absent = automatic placement.
   * Read-only: placement cannot change after creation.
   */
  placementRegion?: string | null;
  idleStopMinutes?: number | null;
  autoSnapshotHours?: number | null;
  /**
   * Resident profile (pricing v3, Cloud only): occupies one of
   * the account's resident slots, does not idle-stop, and its
   * active time is not deducted from the plan's hour pool.
   * Undefined on editions without resident slots.
   */
  resident?: boolean;
  /** User pin marker (pinned profiles sort first). */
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
  /** Cloud only: hosting kind; omitted fields read as cloud. */
  hostKind?: "cloud" | "node";
  /** Hosting node id when hostKind is "node". */
  nodeId?: string | null;
  /** Hosting node display name. */
  nodeName?: string | null;
  /** Hosting node health as last reported by the control plane. */
  nodeStatus?: "pending" | "online" | "suspect" | "offline" | "revoked" | null;
  /** Automatic cloud failover record (cloud profiles moved after node loss). */
  failover?: {
    nodeName?: string | null;
    at: string;
    dataAsOf?: string | null;
  } | null;
}

/** One hosting node the create dialog may place a browser on. */
export interface PlaceableNode {
  id: string;
  name: string;
  status: "pending" | "online" | "suspect" | "offline" | "revoked";
  engines: { id: string; available: boolean }[];
  capacityMax?: number | null;
  runningCount?: number;
}

export interface BrowserCapabilities {
  /** Screen size fields (the fingerprint platform is fixed to Windows, ADR-0048). */
  platformScreen?: boolean;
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
   * omitted). Both editions persist pinned state.
   */
  pin?: boolean;
  /**
   * Adapter exposes the secure store: the detail page lists
   * entries linked to the browser and can copy a password via a
   * reveal call, and the secure store page manages all entries.
   * Default false when omitted.
   */
  vault?: boolean;
  /**
   * Adapter serves the proxy library (/v1/proxies): the proxies
   * page, the create dialog's library picker and the detail
   * page's rebind control. Default false when omitted.
   */
  proxies?: boolean;
  /**
   * Adapter implements proxyCheckUri (stateless exit check for a
   * raw proxy URI via /v1/geo). Default false when omitted:
   * editions whose backend refuses arbitrary-proxy probing keep
   * the create form's pre-check hidden. Both editions share the
   * http-adapter, so this flag — not method presence — is the gate.
   */
  proxyUriCheck?: boolean;
  /**
   * Adapter supports the cameraPassthrough profile setting and
   * the player's camera channel (default false when omitted).
   */
  cameraPassthrough?: boolean;
  /**
   * Adapter serves the detail runtime insights endpoints
   * (operation stream + metrics). Default false when omitted so
   * editions without those routes never poll or show an empty panel.
   */
  insights?: boolean;
  /**
   * Platform serves more than one instance type (browsers and
   * phones): shows the instance-type tabs. Default false so
   * browser-only editions keep the plain list.
   */
  instanceTypes?: boolean;
  /**
   * Adapter exposes placeable hosting nodes: create dialog shows
   * hosting placement, detail shows hosting fact.
   */
  nodes?: boolean;
  /**
   * Adapter supports choosing a cloud placement region at
   * creation (contract PLACEMENT_REGIONS): the create dialog
   * shows the region selector for cloud placement and the chosen
   * region is displayed on the card and detail. Default false
   * when omitted (self-hosted places on its own host).
   */
  placementRegions?: boolean;
  /**
   * Adapter implements managed API keys (apiKeys client below):
   * the host shows the API keys page. Default false when omitted
   * so editions without /v1/apiKeys never link to it.
   */
  apiKeys?: boolean;
}

/** One secure store entry as the detail page may show it — never a password. */
export interface VaultEntrySummary {
  id: string;
  site: string;
  username: string;
  /** How the agent may use this credential (optional). */
  agentPermission?: "auto" | "ask" | null;
}

export type VaultCategory = "ecommerce" | "payment" | "social" | "general";
export type VaultAgentPermission = "auto" | "ask";

/** A full secure store entry: metadata plus the note, never the password. */
export interface VaultEntry {
  id: string;
  site: string;
  username: string;
  displayName: string | null;
  category: VaultCategory;
  agentPermission: VaultAgentPermission;
  profileId: string | null;
  profileIds: string[];
  totpConfigured: boolean;
  note?: string;
  createTime: string;
  updateTime: string;
}

/**
 * Create/update payload for a secure store entry. On update,
 * omitting a secret field (password, note, totpSecret) leaves
 * that part of the sealed payload unchanged.
 */
export interface VaultEntryInput {
  site?: string;
  username?: string;
  displayName?: string | null;
  category?: VaultCategory;
  agentPermission?: VaultAgentPermission;
  profileId?: string | null;
  profileIds?: string[];
  password?: string;
  note?: string;
  totpSecret?: string;
}

/** A live TOTP code for an entry with a configured secret. */
export interface VaultTotpCode {
  code: string;
  remainingSeconds: number;
  period: number;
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

/** Engine ids, mirroring the @veltab/contract catalog. */
export type ProfileEngineId = EngineId;

export interface CreateBrowserInput {
  displayName: string;
  timezone: string;
  language: string;
  proxyUri?: string;
  /** Bind a proxy-library entry at creation (capability: proxies); wins over proxyUri. */
  proxyId?: string;
  tags: string[];
  startUrl?: string;
  startImmediately: boolean;
  screen?: string;
  /** Only sent when the cameraPassthrough capability is on. */
  cameraPassthrough?: boolean;
  /**
   * Engine chosen at creation. Only sent when the user's pick
   * differs from what the server would choose on its own (the
   * edition default); an omitted field keeps the server-side
   * default behavior.
   */
  engine?: ProfileEngineId;
  /**
   * "cloud" default or "node:<nodeId>", only sent when
   * capabilities.nodes is on and user picked a node.
   */
  placement?: string;
  /**
   * Cloud placement region (contract PLACEMENT_REGIONS). Only
   * sent when capabilities.placementRegions is on, placement is
   * cloud, and the user picked a region other than Auto.
   */
  placementRegion?: PlacementRegion;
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

export type ProxyProtocol = "http" | "https" | "socks4" | "socks5" | "socks5h";

export type ProxyStatus = "unknown" | "ok" | "failed";

/**
 * One proxy-library entry as the API serves it — credentials are
 * never part of the shape; hasAuth is the only auth signal.
 */
export interface ProxyInfo {
  id: string;
  displayName: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  /** "<host>:<port>" display form. */
  address: string;
  region: string | null;
  /**
   * Detected exit, recorded by the server when the proxy was
   * added, its connection changed, or it was last tested. Null
   * until a detection succeeds; editions that predate automatic
   * detection omit the fields entirely.
   */
  exitIp?: string | null;
  exitCountry?: string | null;
  exitRegion?: string | null;
  exitCity?: string | null;
  exitTimezone?: string | null;
  exitLanguage?: string | null;
  note: string;
  hasAuth: boolean;
  status: ProxyStatus;
  latencyMs: number | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  profiles: { id: string; displayName: string; state: string }[];
  createTime: string;
  updateTime: string;
}

/** Create body for a library proxy; empty username/password = no auth. */
export interface ProxyInput {
  displayName: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
  region?: string | null;
  note?: string;
}

/**
 * Patch body: omitted credential fields keep the stored values;
 * an explicit empty string clears that field.
 */
export interface ProxyPatch {
  displayName?: string;
  protocol?: ProxyProtocol;
  host?: string;
  port?: number;
  username?: string | null;
  password?: string | null;
  region?: string | null;
  note?: string;
}

export interface SelfcheckItem {
  name: string;
  status: string;
  detail: string;
}

/** One real backend operation on a browser (command stream). */
export interface ProfileOperation {
  id: string;
  kind: string;
  status: "ok" | "error";
  latencyMs: number | null;
  actor?: string | null;
  detail?: Record<string, unknown>;
  at: string;
}

/** Measured runtime metrics for a browser; unknown values are null. */
export interface ProfileMetrics {
  profileId: string;
  state: string;
  startedAt?: string | null;
  uptimeSeconds?: number | null;
  statusLatencyMs?: number | null;
  avgOperationLatencyMs?: number | null;
  p95OperationLatencyMs?: number | null;
  operationsLast24h?: number;
  operationsErrors24h?: number;
  disk?: { totalMb: number; cacheMb: number } | null;
  resources?: {
    vcpu: number;
    memoryMib: number;
    diskMb: number;
  } | null;
  sampledAt?: string;
}

/** One audit-log row, normalized across editions. */
export interface AuditEntry {
  /** Cloud rows carry an id; open-source rows may omit it. */
  id?: string;
  at: string;
  actor: string;
  /**
   * Human-readable actor label (name/email) resolved by the
   * backend when it can; surfaces render this instead of the raw
   * actor string, which may be an opaque user id.
   */
  actorLabel?: string;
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

/** API key permission scope: read (viewer), write (operator), manage (admin). */
export type ApiKeyScope = "read" | "write" | "manage";

/** One managed API key as the keys page shows it — never the secret. */
export interface ApiKeyInfo {
  /** Resource name, "apiKeys/<id>". */
  name: string;
  displayName: string;
  role?: string;
  scope?: ApiKeyScope;
  /** Plaintext prefix ("vtb_" + 8 chars), for recognition only. */
  prefix: string;
  /** Browser scope; empty or omitted = every browser. */
  profileIds?: string[];
  expiresAt?: string | null;
  lastUsedAt?: string | null;
  revokeTime?: string;
  createTime: string;
  calls24h?: number;
  successRate?: number | null;
  state?: "active" | "expired" | "revoked";
}

/** Account-wide key statistics for the keys page header cards. */
export interface ApiKeyStats {
  totalKeys: number;
  activeKeys: number;
  expiringKeys: number;
  calls24h: number;
  errors24h: number;
  successRate: number | null;
  recentSource: string | null;
  recentSourceAt: string | null;
}

export interface ApiKeyCreateInput {
  displayName: string;
  scope: ApiKeyScope;
  /** Days until expiry; omitted = never expires. */
  expiresInDays?: number;
  profileIds?: string[];
}

export interface ApiKeyUpdateInput {
  displayName?: string;
  scope?: ApiKeyScope;
  /** Days from now, or null to clear the expiry. */
  expiresInDays?: number | null;
  profileIds?: string[];
}

/** Managed API key operations (capability: apiKeys). */
export interface ApiKeysClient {
  list(options?: {
    includeRevoked?: boolean;
  }): Promise<{ apiKeys: ApiKeyInfo[]; stats?: ApiKeyStats }>;
  /** The response carries the plaintext key, shown once. */
  create(input: ApiKeyCreateInput): Promise<ApiKeyInfo & { key: string }>;
  update(id: string, input: ApiKeyUpdateInput): Promise<ApiKeyInfo>;
  /** Revoke a key; purge=true permanently deletes a revoked key. */
  remove(id: string, purge?: boolean): Promise<void>;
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
   * (the open-source single-host backend) simply omit this
   * method; consumers then keep their ≥120s fallback poll (see
   * useAccountEvents / FALLBACK_POLL_INTERVAL_MS in
   * browser-shared) and behave no worse than polling alone.
   */
  subscribeEvents?: (cb: (e: ConsoleEvent) => void) => () => void;
  list(params?: BrowserListParams): Promise<BrowserListResult>;
  get(id: string): Promise<BrowserProfile>;
  create(input: CreateBrowserInput): Promise<unknown>;
  update(id: string, input: UpdateBrowserInput): Promise<unknown>;
  start(id: string): Promise<unknown>;
  stop(id: string): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  /** ids omitted = every browser (stop-all). */
  batch(action: "start" | "stop" | "delete", ids?: string[]): Promise<BatchResult>;
  clone(id: string, name?: string): Promise<unknown>;
  /** Screenshot URL for a running browser, or null when unavailable. */
  screenshotUrl(id: string, tick: number): string | null;
  /**
   * Current frame version of a running browser's preview, or null
   * when the profile is not running/ready (or the backend predates
   * change-driven previews). The token changes only when the guest
   * desktop frame changed; thumbnails poll this and download a new
   * frame solely on a change.
   */
  screenshotVersion(id: string): Promise<string | null>;
  /**
   * URL of the preview-sized (downscaled) screenshot for one frame
   * version — the version in the query keys the download to the
   * frame the version poll just reported.
   */
  screenshotThumbUrl(id: string, version: string): string | null;
  remoteUrl(id: string, mode: "watch" | "control"): Promise<{ url: string }>;
  /** Session for the embedded player; remoteUrl stays for pop-out. */
  remoteSession(id: string, mode: "watch" | "control"): Promise<RemoteSession>;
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
  /**
   * Stateless exit check for a raw proxy URI, before any profile
   * exists (capability: proxyUriCheck). Editions whose backend
   * refuses arbitrary-proxy probing omit the capability and the UI
   * hides the pre-check; creation still detects the exit server-side.
   */
  proxyCheckUri?(proxyUri: string): Promise<ProxyCheckResult>;
  calibrate(id: string): Promise<{ changed: boolean; geo?: ProxyCheckResult["geo"] }>;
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
  /** Real operation stream for one browser (optional capability). */
  profileOperations?(id: string): Promise<ProfileOperation[]>;
  /**
   * Append one client-reported stream event (a watch-stream
   * disconnect episode from the embedded player) to the
   * profile's operation stream. Telemetry, best-effort: callers
   * fire and forget, and editions whose backend predates the
   * route simply drop the event.
   */
  recordStreamEvent?(id: string, event: StreamEventInput): Promise<void>;
  /** Measured runtime metrics for one browser (optional capability). */
  profileMetrics?(id: string): Promise<ProfileMetrics | null>;
  /**
   * The platform's current default engine: the create dialog
   * pre-selects it and treats an unchanged pick as "no explicit
   * engine". Editions without a platform-settings concept omit
   * this; the dialog then falls back to the contract's edition
   * default.
   */
  platformDefaultEngine?(): Promise<ProfileEngineId>;
  /** Proxy library (capability: proxies). */
  listProxies?(): Promise<ProxyInfo[]>;
  createProxy?(input: ProxyInput): Promise<ProxyInfo>;
  updateProxy?(id: string, patch: ProxyPatch): Promise<ProxyInfo>;
  deleteProxy?(id: string): Promise<void>;
  testProxy?(id: string): Promise<ProxyInfo>;
  /** ids omitted = test every stored proxy (server caps the batch). */
  batchTestProxies?(ids?: string[]): Promise<ProxyInfo[]>;
  bindProxy?(proxyId: string, profileId: string): Promise<ProxyInfo>;
  unbindProxy?(proxyId: string, profileId: string): Promise<ProxyInfo>;
  /** Secure store entries linked to one browser (capability: vault). */
  listVaultEntries?(profileId: string): Promise<VaultEntrySummary[]>;
  /** All secure store entries, optionally searched (capability: vault). */
  listAllVaultEntries?(params?: { q?: string }): Promise<VaultEntry[]>;
  /** One secure store entry including its note (capability: vault). */
  getVaultEntry?(entryId: string): Promise<VaultEntry>;
  createVaultEntry?(input: VaultEntryInput): Promise<VaultEntry>;
  updateVaultEntry?(entryId: string, input: VaultEntryInput): Promise<VaultEntry>;
  deleteVaultEntry?(entryId: string): Promise<void>;
  /** Live TOTP code for an entry with a configured secret (capability: vault). */
  revealVaultTotp?(entryId: string): Promise<VaultTotpCode>;
  /** Placeable hosting nodes for the create dialog (capability: nodes). */
  listPlaceableNodes?(): Promise<PlaceableNode[]>;
  /**
   * Reveals one secure store entry's password for a copy action.
   * Every call is audit-logged server-side; never cache the result.
   */
  revealVaultPassword?(entryId: string): Promise<string>;
  usage?(): Promise<UsageSummary>;
  /** Managed API keys (capability: apiKeys). */
  apiKeys?: ApiKeysClient;
  backup?: {
    export(password: string): Promise<Blob | void>;
    import(file: File, password: string, overwrite: boolean): Promise<BackupResult>;
  };
}
