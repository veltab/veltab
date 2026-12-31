/**
 * The one BrowserAdapter implementation both editions mount: typed
 * calls over the shared /v1 wire contract (@veltab/contract). Hosts
 * compose it with their capability flags and (optionally) an event
 * stream; no edition keeps a hand-written adapter anymore.
 *
 * Error contract: failures throw HttpApiError, which carries the
 * AIP-193 status plus the machine-readable reason/metadata the
 * console's apiErrorText understands.
 */
import type { CreateProfileRequest, ProfileResource, UpdateProfileRequest } from "@veltab/contract";
import type {
  ApiKeyInfo,
  ApiKeyStats,
  AuditEntry,
  BackupResult,
  BatchResult,
  BrowserAdapter,
  BrowserCapabilities,
  BrowserListParams,
  BrowserListResult,
  BrowserProfile,
  BrowserSnapshot,
  CreateBrowserInput,
  PlaceableNode,
  ProfileEngineId,
  ProfileMetrics,
  ProfileOperation,
  ProxyCheckResult,
  ProxyInfo,
  ProxyInput,
  ProxyPatch,
  RemoteSession,
  SelfcheckItem,
  StreamEventInput,
  UpdateBrowserInput,
  UsageSummary,
  VaultEntry,
  VaultEntryInput,
  VaultEntrySummary,
  VaultTotpCode,
} from "./adapter";
import type { ConsoleEvent } from "./browser-shared";

type ProfileResourceWithNodes = ProfileResource & {
  hostKind?: "containers" | "node";
  nodeId?: string | null;
  nodeName?: string | null;
  nodeStatus?: "pending" | "online" | "suspect" | "offline" | "revoked" | null;
  failover?: {
    nodeId?: string;
    nodeName?: string | null;
    at: string;
    dataAsOf?: string | null;
  } | null;
};

interface PlaceableNodeResource {
  name?: string;
  id: string;
  displayName: string;
  state: string;
  capacityMax?: number | null;
  runningCount?: number;
  engines?: { id: string; available: boolean }[];
}

interface NodeFailoverWirePayload {
  nodeId?: string;
  nodeName?: string | null;
  startedProfileIds?: string[];
  dataAsOf?: number | null;
}

interface NodeStatusWirePayload {
  nodeId?: string;
  status?: string;
}

type WireEvent =
  | ConsoleEvent
  | ({
      type: "node.failover";
      payload?: NodeFailoverWirePayload;
    } & NodeFailoverWirePayload)
  | ({
      type: "node.status";
      payload?: NodeStatusWirePayload;
    } & NodeStatusWirePayload);

/** An HTTP failure with the AIP-193 body fields attached. */
export class HttpApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reason?: string,
    readonly metadata?: Record<string, string>,
  ) {
    super(message);
    this.name = "HttpApiError";
  }
}

export interface HttpAdapterOptions {
  /** Capability flags the host declares for this edition. */
  capabilities: BrowserCapabilities;
  /**
   * Fetch implementation; defaults to same-origin fetch with
   * credentials included. Hosts with a separate API origin or an
   * auth wrapper pass their own.
   */
  fetch?: typeof fetch;
  /** WebSocket factory for the event stream; default is global WebSocket. */
  WebSocket?: typeof WebSocket;
}

function normalizeProfile(resource: ProfileResourceWithNodes): BrowserProfile {
  return {
    id: resource.id,
    displayName: resource.displayName,
    state: resource.state,
    stopReason: resource.stopReason ?? null,
    startFailure: resource.startFailure ?? null,
    startProgress: resource.startProgress ?? null,
    controller: resource.controller ?? "unknown",
    seed: resource.fingerprintSeed,
    timezone: resource.timezone,
    language: resource.language,
    timezoneAuto: resource.timezoneAuto ?? false,
    languageAuto: resource.languageAuto ?? false,
    proxyHost: resource.proxyHost ?? null,
    proxyId: resource.proxyId ?? null,
    hasProxy: Boolean(resource.proxyUri),
    proxyUriMasked: resource.proxyUri ?? null,
    tags: resource.tags,
    startUrl: resource.startUrl ?? null,
    platform: resource.platform,
    screen: resource.screenSize ?? null,
    chromeVersion: resource.chromeVersion ?? null,
    engine: resource.engine,
    region: resource.region ?? null,
    placementRegion: resource.placementRegion ?? null,
    idleStopMinutes: resource.idleStopMinutes ?? null,
    autoSnapshotHours: resource.autoSnapshotHours ?? null,
    resident: resource.resident,
    pinned: resource.pinned,
    cameraPassthrough: resource.cameraPassthrough,
    hostKind: resource.hostKind === "node" ? "node" : "cloud",
    nodeId: resource.nodeId ?? null,
    nodeName: resource.nodeName ?? null,
    nodeStatus: resource.nodeStatus ?? null,
    failover: resource.failover ?? null,
    createdAt: resource.createTime,
    startedAt: resource.startedAt ?? null,
    viewerCount: resource.viewerCount ?? null,
    lease: resource.lease ?? null,
    connection: resource.connection
      ? {
          cdpEndpoint: resource.connection.cdpPath ?? null,
          playwrightEndpoint: resource.connection.playwrightPath ?? null,
          mcpEndpoint: resource.connection.mcpPath ?? null,
        }
      : null,
    cdpReady: resource.cdpReady,
  };
}

function normalizeSnapshot(row: {
  id: string;
  label?: string | null;
  kind?: string | null;
  sizeBytes?: number | null;
  createdAt?: string | null;
  createTime?: string | null;
}): BrowserSnapshot {
  return { ...row, createdAt: row.createdAt ?? row.createTime ?? null };
}

/** Backup import with a multipart body (export keeps JSON + blob). */
export async function importBackup(
  file: File,
  password: string,
  overwrite: boolean,
  doFetch: typeof fetch,
): Promise<BackupResult> {
  const form = new FormData();
  form.append("file", file);
  form.append("password", password);
  form.append("overwrite", overwrite ? "true" : "false");
  const response = await doFetch("/v1/backup:import", { method: "POST", body: form });
  if (!response.ok) throw new HttpApiError(response.status, "backup import failed");
  const body = (await response.json()) as {
    restored?: number | unknown[];
    skipped?: number | unknown[];
  };
  if (body.restored !== undefined || body.skipped !== undefined) {
    return {
      restored: Array.isArray(body.restored) ? body.restored.length : (body.restored ?? 0),
      skipped: Array.isArray(body.skipped) ? body.skipped.length : (body.skipped ?? 0),
    };
  }
  return body as BackupResult;
}

export function createHttpAdapter(options: HttpAdapterOptions): BrowserAdapter {
  const doFetch =
    options.fetch ?? ((input, init) => fetch(input, { credentials: "include", ...init }));

  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const response = await doFetch(path, init);
    if (response.ok) return response;
    let message = `${response.status}`;
    let reason: string | undefined;
    let metadata: Record<string, string> | undefined;
    try {
      const body = (await response.json()) as {
        error?: {
          message?: string;
          details?: { reason?: string; metadata?: Record<string, string> }[];
        };
      };
      message = body.error?.message ?? message;
      const info = body.error?.details?.find((detail) => detail.reason);
      reason = info?.reason;
      metadata = info?.metadata;
    } catch {
      // Non-JSON error body: keep the status text.
    }
    throw new HttpApiError(response.status, message, reason, metadata);
  };

  const json = async <T>(path: string, init?: RequestInit): Promise<T> =>
    (await request(path, init)).json() as Promise<T>;

  const post = async <T>(path: string, body?: unknown): Promise<T> =>
    json<T>(path, {
      method: "POST",
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  /** CDP readiness seen on the last list/get, for screenshotUrl. */
  const cdpReadyById = new Map<string, boolean>();

  const rememberCdpReady = (profile: BrowserProfile): BrowserProfile => {
    cdpReadyById.set(profile.id, Boolean(profile.cdpReady));
    return profile;
  };

  /**
   * List convergence: one adapter instance serves every consumer
   * on a page (the shell's counters, the list page, the detail
   * rail), and each used to fire its own identical full list on
   * mount — 3+ multi-second requests for the same rows. Full
   * (non-conditional) list calls therefore share one in-flight
   * request per parameter set and reuse its result for a few
   * seconds; that window covers the mount burst and nothing
   * longer, so no consumer can act on data older than the TTL.
   *
   * Conditional calls (knownVersion, the 120 s fallback poll)
   * never read the result cache: answering notModified locally
   * from a cached version could hide a change for a whole poll
   * cycle, so a conditional always asks the server unless an
   * identical conditional is already in flight. A conditional
   * that comes back with data is a fresh full page for its
   * filter set and does populate the cache.
   *
   * Mutations invalidate everything: the generation bump makes
   * every cached entry and in-flight result written before the
   * mutation unusable, so a state change is never masked by a
   * result fetched before it.
   */
  const LIST_CACHE_TTL_MS = 3_000;
  let listGeneration = 0;
  const listCache = new Map<
    string,
    { generation: number; expiresAt: number; result: BrowserListResult }
  >();
  const listInflight = new Map<string, Promise<BrowserListResult>>();

  const invalidateListCache = (): void => {
    listGeneration += 1;
    listCache.clear();
    listInflight.clear();
  };

  /** Runs a profile mutation, then invalidates the list cache. */
  const mutate = async <T>(run: () => Promise<T>): Promise<T> => {
    const result = await run();
    invalidateListCache();
    return result;
  };

  const fetchList = async (suffix: string): Promise<BrowserListResult> => {
    const body = await json<{
      profiles?: ProfileResourceWithNodes[];
      nextPageToken?: string | null;
      totalSize?: number;
      version?: string;
      notModified?: boolean;
    }>(`/v1/profiles${suffix}`);
    if (body.notModified) {
      return { profiles: [], notModified: true, version: body.version };
    }
    const profiles = (body.profiles ?? []).map((row) => rememberCdpReady(normalizeProfile(row)));
    return {
      profiles,
      totalSize: body.totalSize ?? profiles.length,
      nextPageToken: body.nextPageToken ?? null,
      version: body.version,
    };
  };

  return {
    capabilities: options.capabilities,

    list: async (params?: BrowserListParams): Promise<BrowserListResult> => {
      const query = new URLSearchParams();
      if (params?.query) query.set("q", params.query);
      if (params?.state) query.set("state", params.state);
      if (params?.pageToken) query.set("page_token", params.pageToken);
      if (params?.pageSize) query.set("page_size", String(params.pageSize));
      const fullSuffix = query.size ? `?${query.toString()}` : "";
      if (params?.knownVersion) query.set("known_version", params.knownVersion);
      const suffix = query.size ? `?${query.toString()}` : "";

      if (!params?.knownVersion) {
        const cached = listCache.get(fullSuffix);
        if (cached && cached.generation === listGeneration && cached.expiresAt > Date.now()) {
          return cached.result;
        }
      }
      const pending = listInflight.get(suffix);
      if (pending) return pending;

      const generation = listGeneration;
      const promise = fetchList(suffix);
      listInflight.set(suffix, promise);
      try {
        const result = await promise;
        if (!result.notModified && generation === listGeneration) {
          listCache.set(fullSuffix, {
            generation,
            expiresAt: Date.now() + LIST_CACHE_TTL_MS,
            result,
          });
        }
        return result;
      } finally {
        if (listInflight.get(suffix) === promise) {
          listInflight.delete(suffix);
        }
      }
    },

    get: async (id: string): Promise<BrowserProfile> => {
      const body = await json<ProfileResourceWithNodes | { profile?: ProfileResourceWithNodes }>(
        `/v1/profiles/${encodeURIComponent(id)}`,
      );
      const resource =
        "profile" in body && body.profile ? body.profile : (body as ProfileResourceWithNodes);
      if (!resource || !resource.id) {
        throw new HttpApiError(404, "profile not found");
      }
      return rememberCdpReady(normalizeProfile(resource));
    },

    create: async (input: CreateBrowserInput): Promise<unknown> => {
      const body: CreateProfileRequest & { placement?: string } = {
        displayName: input.displayName,
        timezone: input.timezone || "auto",
        language: input.language || "auto",
        ...(input.proxyUri ? { proxyUri: input.proxyUri } : {}),
        ...(input.proxyId ? { proxyId: input.proxyId } : {}),
        ...(input.startUrl ? { startUrl: input.startUrl } : {}),
        ...(input.screen ? { screen: input.screen } : {}),
        ...(input.engine ? { engine: input.engine } : {}),
        ...(input.placement ? { placement: input.placement } : {}),
        ...(input.placementRegion ? { placementRegion: input.placementRegion } : {}),
        ...(input.cameraPassthrough ? { cameraPassthrough: true } : {}),
        tags: input.tags,
        start: input.startImmediately,
      };
      return mutate(() => post("/v1/profiles", body));
    },

    update: async (id: string, input: UpdateBrowserInput): Promise<unknown> => {
      const body: UpdateProfileRequest = { ...input };
      return mutate(() =>
        request(`/v1/profiles/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    },

    start: (id: string) => mutate(() => post(`/v1/profiles/${encodeURIComponent(id)}:start`)),
    stop: (id: string) => mutate(() => post(`/v1/profiles/${encodeURIComponent(id)}:stop`)),
    remove: (id: string) =>
      mutate(() =>
        request(`/v1/profiles/${encodeURIComponent(id)}`, {
          method: "DELETE",
        }),
      ),

    batch: async (action, ids): Promise<BatchResult> =>
      mutate(() => post<BatchResult>("/v1/profiles:batch", { action, ids })),

    clone: (id: string, name?: string) =>
      mutate(() => post(`/v1/profiles/${encodeURIComponent(id)}:clone`, name ? { name } : {})),

    screenshotUrl: (id: string, tick: number): string | null => {
      if (!cdpReadyById.get(id)) return null;
      return `/v1/profiles/${encodeURIComponent(id)}/screenshot?t=${tick}`;
    },

    screenshotVersion: async (id: string): Promise<string | null> => {
      try {
        const body = await json<{ version?: unknown }>(
          `/v1/profiles/${encodeURIComponent(id)}/screenshot/version`,
        );
        return typeof body.version === "string" ? body.version : null;
      } catch {
        // 412 (not running) or a backend without frame versions:
        // no version, the thumbnail keeps its last frame.
        return null;
      }
    },

    screenshotThumbUrl: (id: string, version: string): string | null => {
      if (!cdpReadyById.get(id)) return null;
      return (
        `/v1/profiles/${encodeURIComponent(id)}/screenshot` +
        `?variant=thumb&v=${encodeURIComponent(version)}`
      );
    },

    remoteUrl: async (id, mode) => {
      const body = await post<{ url: string }>(
        `/v1/profiles/${encodeURIComponent(id)}:takeoverUrl`,
        { mode },
      );
      return { url: body.url };
    },

    remoteSession: async (id, mode): Promise<RemoteSession> => {
      const body = await post<Partial<RemoteSession> & { url?: string; mode?: string }>(
        `/v1/profiles/${encodeURIComponent(id)}:takeoverUrl`,
        { mode },
      );
      return {
        ...body,
        wsUrl: body.wsUrl ?? "",
        pageUrl: body.pageUrl ?? body.url ?? "",
        mode: body.mode === "control" ? "control" : "watch",
      } as RemoteSession;
    },

    lease: (id, action, force, watcherId) =>
      post(`/v1/profiles/${encodeURIComponent(id)}:lease`, {
        action,
        ...(force ? { force: true } : {}),
        ...(watcherId ? { watcherId } : {}),
      }),

    proxyCheck: (id) => post<ProxyCheckResult>(`/v1/profiles/${encodeURIComponent(id)}:proxyCheck`),

    // Stateless pre-creation exit check: the gateway's /v1/geo
    // probes through the given proxy and returns its geo; latency
    // is the client-measured round trip. A failed probe is a
    // result, not a throw — callers render ok:false inline like a
    // profile proxyCheck failure. Editions without the route omit
    // the proxyUriCheck capability and never call this.
    proxyCheckUri: async (proxyUri: string): Promise<ProxyCheckResult> => {
      const startedAt = Date.now();
      try {
        const body = await json<{ geo?: ProxyCheckResult["geo"] }>(
          `/v1/geo?proxy=${encodeURIComponent(proxyUri)}&force`,
        );
        return { ok: true, latencyMs: Date.now() - startedAt, geo: body.geo };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    calibrate: (id) =>
      mutate(() =>
        post<{ changed: boolean; geo?: ProxyCheckResult["geo"] }>(
          `/v1/profiles/${encodeURIComponent(id)}:calibrate`,
        ),
      ),

    selfcheck: (id) =>
      post<{ checks: SelfcheckItem[] }>(`/v1/profiles/${encodeURIComponent(id)}:selfcheck`),

    listSnapshots: (id) =>
      json<{ snapshots?: BrowserSnapshot[] }>(
        `/v1/profiles/${encodeURIComponent(id)}/snapshots`,
      ).then((body) => (body.snapshots ?? []).map(normalizeSnapshot)),

    createSnapshot: (id, label) =>
      post(`/v1/profiles/${encodeURIComponent(id)}:snapshot`, { label }),

    restoreSnapshot: (id, snapshotId) =>
      mutate(() => post(`/v1/profiles/${encodeURIComponent(id)}:restore`, { snapshotId })),

    deleteSnapshot: (id, snapshotId) =>
      request(
        `/v1/profiles/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}`,
        { method: "DELETE" },
      ),

    listExtensions: (id) =>
      json<{ extensions?: string[] }>(`/v1/profiles/${encodeURIComponent(id)}/extensions`).then(
        (body) => body.extensions ?? [],
      ),

    installExtension: (id, file) => {
      const form = new FormData();
      form.append("file", file);
      return request(`/v1/profiles/${encodeURIComponent(id)}/extensions`, {
        method: "POST",
        body: form,
      });
    },

    removeExtension: (id, name) =>
      request(`/v1/profiles/${encodeURIComponent(id)}/extensions/${encodeURIComponent(name)}`, {
        method: "DELETE",
      }),

    logs: async (id) => {
      const response = await request(`/v1/profiles/${encodeURIComponent(id)}/logs`);
      const text = await response.text();
      if ((response.headers.get("content-type") ?? "").includes("application/json")) {
        try {
          const body = JSON.parse(text) as { logs?: unknown };
          if (typeof body.logs === "string") return body.logs;
        } catch {
          // fall through to raw text
        }
      }
      return text;
    },

    disk: (id) =>
      json<{ totalMb: number; cacheMb: number }>(`/v1/profiles/${encodeURIComponent(id)}/disk`),

    cleanCache: (id) => post(`/v1/profiles/${encodeURIComponent(id)}:cleanCache`),

    profileOperations: async (id) => {
      // The operation-stream panel renders the latest 10 entries.
      const body = await json<{ operations?: ProfileOperation[] }>(
        `/v1/profiles/${encodeURIComponent(id)}/operations?limit=10`,
      );
      return body.operations ?? [];
    },

    recordStreamEvent: async (id, event) => {
      await post(`/v1/profiles/${encodeURIComponent(id)}/stream-events`, event);
    },

    profileMetrics: async (id) => {
      try {
        return await json<ProfileMetrics>(`/v1/profiles/${encodeURIComponent(id)}/metrics`);
      } catch (error) {
        // 404: the edition predates the metrics route. Any other
        // failure (412 FAILED_PRECONDITION, 5xx) propagates so the
        // detail page can show it instead of an empty panel.
        if (error instanceof HttpApiError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },

    listAudit: async (pageToken?: string) => {
      const suffix = pageToken ? `?page_token=${encodeURIComponent(pageToken)}` : "";
      const body = await json<{
        entries?: (AuditEntry & { profileId?: string | null })[];
        nextPageToken?: string;
      }>(`/v1/audit${suffix}`);
      return {
        entries: (body.entries ?? []).map((entry) => ({
          ...entry,
          detail: entry.detail ?? (typeof entry.profileId === "string" ? entry.profileId : null),
        })),
        nextPageToken: body.nextPageToken,
      };
    },

    platformDefaultEngine: () =>
      json<{ defaultEngine?: ProfileEngineId }>("/v1/platform").then(
        (body) => body.defaultEngine ?? "chromium",
      ),

    listProxies: () =>
      json<{ proxies?: ProxyInfo[] }>("/v1/proxies").then((body) => body.proxies ?? []),

    createProxy: (input: ProxyInput) => post<ProxyInfo>("/v1/proxies", input),

    updateProxy: (id: string, patch: ProxyPatch) =>
      request(`/v1/proxies/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      }).then((response) => response.json() as Promise<ProxyInfo>),

    deleteProxy: async (id: string) => {
      await request(`/v1/proxies/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    testProxy: (id: string) => post<ProxyInfo>(`/v1/proxies/${encodeURIComponent(id)}:test`, {}),

    batchTestProxies: (ids?: string[]) =>
      post<{ results?: ProxyInfo[] }>(
        "/v1/proxies:batchTest",
        ids && ids.length > 0 ? { ids } : {},
      ).then((body) => body.results ?? []),

    bindProxy: (proxyId: string, profileId: string) =>
      mutate(() =>
        post<ProxyInfo>(`/v1/proxies/${encodeURIComponent(proxyId)}:bind`, {
          profileId,
        }),
      ),

    unbindProxy: (proxyId: string, profileId: string) =>
      mutate(() =>
        post<ProxyInfo>(`/v1/proxies/${encodeURIComponent(proxyId)}:unbind`, {
          profileId,
        }),
      ),

    listVaultEntries: (profileId) =>
      json<{ entries?: VaultEntrySummary[]; vaultEntries?: VaultEntrySummary[] }>(
        `/v1/vaultEntries?profile_id=${encodeURIComponent(profileId)}`,
      ).then((body) => body.entries ?? body.vaultEntries ?? []),

    listAllVaultEntries: (params) => {
      const query = params?.q ? `?q=${encodeURIComponent(params.q)}` : "";
      return json<{ entries?: VaultEntry[]; vaultEntries?: VaultEntry[] }>(
        `/v1/vaultEntries${query}`,
      ).then((body) => body.vaultEntries ?? body.entries ?? []);
    },

    getVaultEntry: (entryId) => json<VaultEntry>(`/v1/vaultEntries/${encodeURIComponent(entryId)}`),

    createVaultEntry: (input: VaultEntryInput) => post<VaultEntry>("/v1/vaultEntries", input),

    updateVaultEntry: (entryId, input: VaultEntryInput) =>
      json<VaultEntry>(`/v1/vaultEntries/${encodeURIComponent(entryId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }),

    deleteVaultEntry: async (entryId) => {
      await request(`/v1/vaultEntries/${encodeURIComponent(entryId)}`, {
        method: "DELETE",
      });
    },

    revealVaultTotp: (entryId) =>
      post<VaultTotpCode>(`/v1/vaultEntries/${encodeURIComponent(entryId)}:totp`),

    listPlaceableNodes: async (): Promise<PlaceableNode[]> => {
      try {
        const body = await json<{ nodes?: PlaceableNodeResource[] }>("/v1/nodes");
        return (body.nodes ?? []).map((node) => ({
          id: node.id,
          name: node.displayName,
          status: node.state.toLowerCase() as PlaceableNode["status"],
          engines: (node.engines ?? []).map((engine) => ({
            id: engine.id,
            available: engine.available,
          })),
          capacityMax: node.capacityMax ?? null,
          runningCount: node.runningCount ?? 0,
        }));
      } catch {
        return [];
      }
    },

    revealVaultPassword: (entryId) =>
      post<{ password: string }>(`/v1/vaultEntries/${encodeURIComponent(entryId)}:reveal`).then(
        (body) => body.password,
      ),

    usage: () => json<UsageSummary>("/v1/usage"),

    apiKeys: {
      list: (options) =>
        json<{ apiKeys: ApiKeyInfo[]; stats?: ApiKeyStats }>(
          `/v1/apiKeys${options?.includeRevoked ? "?include_revoked=1" : ""}`,
        ),
      create: (input) => post<ApiKeyInfo & { key: string }>("/v1/apiKeys", input),
      update: (id, input) =>
        json<ApiKeyInfo>(`/v1/apiKeys/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        }),
      remove: async (id, purge) => {
        await request(`/v1/apiKeys/${encodeURIComponent(id)}${purge ? "?purge=1" : ""}`, {
          method: "DELETE",
        });
      },
    },

    backup: {
      export: async (password: string) => {
        const response = await request("/v1/backup:export", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password }),
        });
        return response.blob();
      },
      import: (file: File, password: string, overwrite: boolean) =>
        importBackup(file, password, overwrite, doFetch),
    },

    subscribeEvents: options.WebSocket
      ? (cb: (e: ConsoleEvent) => void) => {
          const url = new URL("/v1/account/events", window.location.href);
          url.protocol = url.protocol.replace("http", "ws");
          const socket = new options.WebSocket!(url.toString());
          socket.onmessage = (event) => {
            try {
              const parsed = JSON.parse(String(event.data)) as WireEvent;
              if (parsed.type === "profile-upsert" || parsed.type === "profile-removed") {
                cb(parsed);
                return;
              }
              if (parsed.type === "profile-changed") {
                // Payload-free invalidation from a state flip the
                // backend wrote outside a request path: forward
                // only with a well-formed id, consumers refetch.
                if (typeof parsed.profileId !== "string") return;
                cb({ type: "profile-changed", profileId: parsed.profileId });
                return;
              }
              if (parsed.type === "node.failover") {
                const payload = parsed.payload ?? parsed;
                if (typeof payload.nodeId !== "string") return;
                const dataAsOf = payload.dataAsOf;
                cb({
                  type: "node-failover",
                  nodeId: payload.nodeId,
                  nodeName: payload.nodeName ?? null,
                  profileIds: Array.isArray(payload.startedProfileIds)
                    ? payload.startedProfileIds.filter((id): id is string => typeof id === "string")
                    : [],
                  dataAsOf:
                    typeof dataAsOf === "number" && Number.isFinite(dataAsOf)
                      ? new Date(dataAsOf).toISOString()
                      : null,
                });
                return;
              }
              if (parsed.type === "node.status") {
                const payload = parsed.payload ?? parsed;
                if (typeof payload.nodeId !== "string" || typeof payload.status !== "string") {
                  return;
                }
                cb({
                  type: "node-status",
                  nodeId: payload.nodeId,
                  status: payload.status,
                });
              }
            } catch {
              // Malformed frame: skip it; the fallback poll recovers.
            }
          };
          return () => socket.close();
        }
      : undefined,
  };
}
