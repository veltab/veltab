/**
 * The /v1 profile routes, mounted by both editions. Every route
 * authorizes through the injected `identify` (edition auth) and
 * talks to the shared BrowserService; resources are mapped to the
 * wire contract by the injected `toResource`.
 *
 * Stream proxies (KasmVNC takeover, CDP, camera) are WebSocket
 * upgrades: the URL/auth rewriting rules live here as pure
 * helpers, while the raw byte piping is edition code (Node http
 * upgrade self-hosted, workerd fetch-upgrade in the cloud) — both
 * pipe through the runtime Channel.
 */

import { Hono } from "hono";
import {
  DEFAULTS,
  parseStreamEventBody,
  type ProfileResource,
} from "@veltab/contract";
import type { BrowserService } from "@veltab/browser";
import { ApiError, errorBodyOf, httpCodeOf } from "./errors";
import { assertProfileAllowed, profileAllowed } from "./scope";
import type { GatewayIdentity } from "./index";
import {
  resolveLibraryProxyUri,
  type ProxyLibraryDeps,
} from "./proxies";

export interface ProfileRouteDeps {
  service: BrowserService;
  identify(request: Request): Promise<GatewayIdentity>;
  toResource(
    record: import("@veltab/browser").ProfileRecord,
    status?: import("@veltab/browser").ProfileStatus,
  ): ProfileResource;
  /** Edition-signed takeover/session URL builder (watch/control). */
  takeoverUrl(
    record: import("@veltab/browser").ProfileRecord,
    identity: GatewayIdentity,
    mode: "watch" | "control",
  ): Promise<{
    url: string;
    wsUrl?: string;
    mode: "watch" | "control";
    qualityTier?: "smooth" | "clear";
    clearQualityEntitled?: boolean;
    cameraPassthrough?: boolean;
    cameraWsUrl?: string | null;
  }>;
  /** Screenshot bytes for a ready, running profile (edition channel). */
  screenshot(record: import("@veltab/browser").ProfileRecord): Promise<Uint8Array | null>;
  /**
   * Frame version of a running profile's preview (edition channel):
   * an opaque token that changes only when the guest desktop frame
   * changed. Null when the profile is not running/ready. Editions
   * that omit it keep the plain screenshot route without ETag/304
   * semantics, and the version route answers 412.
   */
  screenshotVersion?(
    record: import("@veltab/browser").ProfileRecord,
  ): Promise<string | null>;
  /**
   * Preview-sized screenshot (the desktop frame downscaled for
   * card/rail thumbnails). Editions that omit it serve the full
   * capture for ?variant=thumb as well.
   */
  screenshotThumb?(
    record: import("@veltab/browser").ProfileRecord,
  ): Promise<Uint8Array | null>;
  /** Self-check for a running profile (edition checks). */
  selfcheck(
    record: import("@veltab/browser").ProfileRecord,
  ): Promise<{ name: string; status: string; detail: string }[]>;
  /** Exit-IP probe (edition mechanism). */
  proxyCheck(record: import("@veltab/browser").ProfileRecord): Promise<{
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
  }>;
  /** Arbitrary-proxy exit-IP detection (open-source capability). */
  geoDetect?(
    proxy: string | null,
    force: boolean,
  ): Promise<{
    ip?: string;
    country?: string;
    city?: string;
    timezone?: string;
    lang?: string;
  }>;
  /** Backup encryption codec (edition concern; FPB1 self-hosted). */
  backupCodec?: {
    encrypt(plain: Uint8Array, password: string): Promise<Uint8Array>;
    decrypt(data: Uint8Array, password: string): Promise<Uint8Array>;
  };
  /** Platform settings (edition default engine). */
  platformDefaultEngine(): Promise<"chromium" | "firefox">;
  /** Audit reader (edition log); omit where absent. */
  listAudit?(pageToken?: string): Promise<{
    entries: { id?: string; at: string; actor: string; action: string; detail?: string | null }[];
    nextPageToken?: string;
  }>;
  /**
   * Proxy-library ports (edition store + codec + probe). When
   * present, the gateway also serves /v1/proxies and profile
   * create/patch may bind an entry via proxyId.
   */
  proxies?: ProxyLibraryDeps;
  /**
   * Notify-webhook sink (edition delivery engine). Called
   * fire-and-forget after lifecycle writes land, with the cloud
   * event names (profile_started / profile_stopped /
   * lease_force_acquired); the edition owns configuration,
   * signing, retries and delivery records. Implementations must
   * not throw.
   */
  notify?(
    event: "profile_started" | "profile_stopped" | "lease_force_acquired",
    record: import("@veltab/browser").ProfileRecord,
  ): void;
  /**
   * Profile-change hint for the edition's event stream, for
   * mutations the service's EventBus cannot see (lease writes go
   * through the LeaseManager, not the service). The edition
   * re-reads the profile and publishes the upsert.
   */
  profileChanged?(profileId: string): void;
  /**
   * Profile operation stream (edition store); omit where absent.
   * When present, :verb commands are recorded and the operations /
   * metrics routes are served.
   */
  operations?: {
    record(entry: ProfileOperationEntry): Promise<void>;
    /** Newest-first entries for one profile. */
    list(profileId: string, limit: number): Promise<ProfileOperationEntry[]>;
  };
  /** Container resources for the metrics route; null when unknown. */
  metricsResources?(): { vcpu: number; memoryMib: number; diskMb: number } | null;
}

/** One recorded :verb command on a profile (the insights stream). */
export interface ProfileOperationEntry {
  id: string;
  profileId: string;
  kind: string;
  status: "ok" | "error";
  latencyMs: number | null;
  actor: string | null;
  detail?: Record<string, unknown>;
  at: string;

}

function requireOperate(identity: GatewayIdentity): void {
  if (!identity.canOperate) {
    throw new ApiError("PERMISSION_DENIED", "viewer role cannot operate", "VIEWER_READ_ONLY");
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as unknown;
    return (body ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function profileRoutes(deps: ProfileRouteDeps): Hono {
  const app = new Hono();
  const record404 = () => new ApiError("NOT_FOUND", "profile not found", "PROFILE_NOT_FOUND");

  const requireRecord = async (id: string) => {
    const record = await deps.service.get(id);
    if (!record) throw record404();
    return record;
  };

  // List: server-side search + pagination + conditional responses.
  app.get("/v1/profiles", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const url = new URL(context.req.raw.url);
    const all = await deps.service.statuses();
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const state = url.searchParams.get("state");
    let rows = all;
    if (identity.profileIds && identity.profileIds.length > 0) {
      const allowed = new Set(identity.profileIds);
      rows = rows.filter((row) => allowed.has(row.record.id));
    }
    if (q) {
      rows = rows.filter(
        (row) =>
          row.record.displayName.toLowerCase().includes(q) ||
          row.record.tags.some((tag) => tag.toLowerCase().includes(q)),
      );
    }
    if (state === "running" || state === "stopped") {
      rows = rows.filter((row) => row.running === (state === "running"));
    }
    const pageSize = Math.max(1, Math.min(100, Number(url.searchParams.get("page_size")) || 50));
    const pageToken = url.searchParams.get("page_token");
    let startIndex = 0;
    if (pageToken) {
      const parsed = Number.parseInt(pageToken, 10);
      if (!Number.isNaN(parsed)) startIndex = parsed;
    }
    const page = rows.slice(startIndex, startIndex + pageSize);
    const nextIndex = startIndex + page.length;
    // The version is the max updateTime; equal version => notModified.
    const version = rows.reduce<string>(
      (max, row) => ((row.record.updatedAt ?? "") > max ? (row.record.updatedAt ?? "") : max),
      "",
    );
    const knownVersion = url.searchParams.get("known_version");
    if (knownVersion && knownVersion === version && page.length === rows.length) {
      return context.json({ notModified: true, version });
    }
    return context.json({
      profiles: page.map((row) => deps.toResource(row.record, row)),
      totalSize: rows.length,
      nextPageToken: nextIndex < rows.length ? String(nextIndex) : null,
      version,
    });
  });

  app.post("/v1/profiles", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const body = await readJson(context.req.raw);
    // A proxyId binds a library entry: resolve its URI server-side
    // (credentials never round-trip through the client) and record
    // the binding on the profile. proxyId wins over a direct
    // proxyUri when both are sent.
    let proxyUri =
      typeof body["proxyUri"] === "string" ? body["proxyUri"] : undefined;
    let proxyId: string | undefined;
    if (typeof body["proxyId"] === "string" && body["proxyId"]) {
      if (!deps.proxies) {
        throw new ApiError(
          "INVALID_ARGUMENT",
          "proxy library is not available on this server",
          "PROXY_NOT_SUPPORTED",
        );
      }
      proxyUri = await resolveLibraryProxyUri(deps.proxies, body["proxyId"]);
      proxyId = body["proxyId"];
    }
    const record = await deps.service.create({
      displayName: String(body["displayName"] ?? body["name"] ?? ""),
      timezone: String(body["timezone"] ?? "auto"),
      language: String(body["language"] ?? "auto"),
      proxyUri,
      proxyId,
      engine: typeof body["engine"] === "string" ? body["engine"] : undefined,
      screen: typeof body["screen"] === "string" ? body["screen"] : undefined,
      tags: Array.isArray(body["tags"]) ? (body["tags"] as string[]) : [],
      startUrl: typeof body["startUrl"] === "string" ? body["startUrl"] : undefined,
      cameraPassthrough: Boolean(body["cameraPassthrough"]),
      seed: typeof body["fingerprintSeed"] === "number" ? body["fingerprintSeed"] : undefined,
      start: Boolean(body["start"]),
    });
    return context.json({ profile: deps.toResource(record) }, 201);
  });

  app.get("/v1/profiles/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const id = context.req.param("id");
    const record = await requireRecord(id);
    assertProfileAllowed(identity, id);
    const status = await deps.service.status(id);
    return context.json({ profile: deps.toResource(record, status) });
  });

  app.patch("/v1/profiles/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const id = context.req.param("id");
    const before = await requireRecord(id);
    assertProfileAllowed(identity, id);
    const body = await readJson(context.req.raw);
    // proxyId binds/unbinds a library entry (resolved server-side);
    // a direct proxyUri edit without proxyId detaches the binding
    // in the service. proxyId wins when both are sent.
    const proxyPatch: { proxyUri?: string | null; proxyId?: string | null } = {};
    if (typeof body["proxyId"] === "string" && body["proxyId"]) {
      if (!deps.proxies) {
        throw new ApiError(
          "INVALID_ARGUMENT",
          "proxy library is not available on this server",
          "PROXY_NOT_SUPPORTED",
        );
      }
      proxyPatch.proxyUri = await resolveLibraryProxyUri(
        deps.proxies,
        body["proxyId"],
      );
      proxyPatch.proxyId = body["proxyId"];
    } else if (body["proxyId"] === null) {
      proxyPatch.proxyUri = null;
      proxyPatch.proxyId = null;
    } else if (body["proxyUri"] !== undefined) {
      proxyPatch.proxyUri =
        body["proxyUri"] === null ? null : String(body["proxyUri"]);
    }
    // Proxy change on a running profile (direct edit or library
    // bind/unbind): saved now, applied at the next start; the
    // response reports restartRequired (the cloud API's ADR-0039
    // semantics).
    const nextProxy = proxyPatch.proxyUri === "" ? null : proxyPatch.proxyUri;
    const proxyChanged =
      proxyPatch.proxyUri !== undefined && nextProxy !== (before.proxyUri ?? null);

    const record = await deps.service.update(id, {
      ...(body["displayName"] !== undefined ? { displayName: String(body["displayName"]) } : {}),
      ...(body["timezone"] !== undefined ? { timezone: String(body["timezone"]) } : {}),
      ...(body["language"] !== undefined ? { language: String(body["language"]) } : {}),
      ...proxyPatch,
      ...(body["tags"] !== undefined && Array.isArray(body["tags"])
        ? { tags: body["tags"] as string[] }
        : {}),
      ...(body["startUrl"] !== undefined
        ? { startUrl: body["startUrl"] === null ? null : String(body["startUrl"]) }
        : {}),
      ...(body["screen"] !== undefined ? { screenOverride: String(body["screen"]) } : {}),
      ...(body["cameraPassthrough"] !== undefined
        ? { cameraPassthrough: Boolean(body["cameraPassthrough"]) }
        : {}),
      ...(body["idleStopMinutes"] !== undefined
        ? {
            idleStopMinutes:
              body["idleStopMinutes"] === null ? null : Number(body["idleStopMinutes"]),
          }
        : {}),
      ...(body["autoSnapshotHours"] !== undefined
        ? {
            autoSnapshotHours:
              body["autoSnapshotHours"] === null ? null : Number(body["autoSnapshotHours"]),
          }
        : {}),
      ...(body["resident"] !== undefined ? { resident: Boolean(body["resident"]) } : {}),
      ...(body["pinned"] !== undefined ? { pinned: Boolean(body["pinned"]) } : {}),
    });
    const restartRequired = proxyChanged && (await deps.service.status(id)).running;
    return context.json({
      profile: deps.toResource(record),
      ...(restartRequired ? { restartRequired: true } : {}),
    });
  });

  app.delete("/v1/profiles/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const id = context.req.param("id");
    await requireRecord(id);
    assertProfileAllowed(identity, id);
    const deleteData = new URL(context.req.raw.url).searchParams.get("deleteData") !== "false";
    await deps.service.remove(id, { deleteData });
    return context.json({});
  });

  // Custom methods (AIP-136): the segment carries "<id>:<verb>"
  // (Hono cannot hold two parameters in one segment).
  const VERBS = new Set([
    "start",
    "stop",
    "clone",
    "calibrate",
    "selfcheck",
    "proxyCheck",
    "cleanCache",
    "takeoverUrl",
    "lease",
    "snapshot",
    "restore",
  ]);
  app.post("/v1/profiles/:segment", async (context) => {
    const segment = context.req.param("segment")!;
    const index = segment.lastIndexOf(":");
    const verb = index === -1 ? "" : segment.slice(index + 1);
    const id = index === -1 ? "" : segment.slice(0, index);
    if (!VERBS.has(verb) || id === "") {
      throw new ApiError("NOT_FOUND", "unknown profile method");
    }
    if (!deps.operations) {
      return dispatchVerb(verb, id, context.req.raw, context, deps);
    }
    // Record the command into the operation stream (kind, status,
    // latency, actor) — recording never breaks the command itself.
    const operations = deps.operations;
    const started = Date.now();
    let httpStatus = 0;
    let failed = false;
    try {
      const response = await dispatchVerb(verb, id, context.req.raw, context, deps);
      httpStatus = response.status;
      failed = response.status >= 400;
      return response;
    } catch (error) {
      failed = true;
      httpStatus = httpCodeOf(error);
      throw error;
    } finally {
      try {
        const identity = await deps.identify(context.req.raw);
        await operations.record({
          id: `op_${started.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
          profileId: id,
          kind: verb,
          status: failed ? "error" : "ok",
          latencyMs: Date.now() - started,
          actor: identity.actor,
          detail: { status: httpStatus },
          at: new Date().toISOString(),
        });
      } catch {
        // Best-effort, like the audit log.
      }
    }
  });

  app.post("/v1/profiles:batch", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const body = await readJson(context.req.raw);
    const action = String(body["action"] ?? "");
    if (action !== "start" && action !== "stop" && action !== "delete") {
      throw new ApiError("INVALID_ARGUMENT", "action must be start, stop, or delete");
    }
    const ids = Array.isArray(body["ids"]) ? (body["ids"] as string[]).map(String) : [];
    const results: { id: string; ok: boolean; error?: string }[] = [];
    for (const id of ids.length ? ids : (await deps.service.list()).map((record) => record.id)) {
      if (!profileAllowed(identity, id)) {
        results.push({
          id,
          ok: false,
          error: "This API key is not scoped to that browser.",
        });
        continue;
      }
      try {
        if (action === "start") {
          await deps.service.start(id);
          const started = await deps.service.get(id);
          if (started) deps.notify?.("profile_started", started);
        } else if (action === "stop") {
          await deps.service.stop(id);
          const stopped = await deps.service.get(id);
          if (stopped) deps.notify?.("profile_stopped", stopped);
        } else await deps.service.remove(id, { deleteData: true });
        results.push({ id, ok: true });
      } catch (error) {
        const body = errorBodyOf(error);
        results.push({ id, ok: false, error: body.message });
      }
    }
    return context.json({ results });
  });

  // Snapshots collection + members.
  app.get("/v1/profiles/:id/snapshots", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const id = context.req.param("id");
    await requireRecord(id);
    assertProfileAllowed(identity, id);
    const snapshots = await deps.service.listSnapshots(id);
    return context.json({
      snapshots: snapshots.map((snapshot) => ({
        id: snapshot.name,
        label: snapshot.name,
        sizeBytes: snapshot.sizeBytes,
        createdAt: snapshot.createdAt,
      })),
    });
  });
  app.delete("/v1/profiles/:id/snapshots/:sid", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    await requireRecord(context.req.param("id"));
    assertProfileAllowed(identity, context.req.param("id"));
    await deps.service.deleteSnapshot(context.req.param("id")!, context.req.param("sid")!);
    return context.json({});
  });

  // Extensions.
  app.get("/v1/profiles/:id/extensions", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const id = context.req.param("id");
    await requireRecord(id);
    assertProfileAllowed(identity, id);
    return context.json({ extensions: await deps.service.listExtensions(id) });
  });
  app.post("/v1/profiles/:id/extensions", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const id = context.req.param("id");
    const record = await requireRecord(id);
    assertProfileAllowed(identity, id);
    const form = await context.req.raw.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("INVALID_ARGUMENT", "multipart field file is required");
    }
    const name = await deps.service.installExtension(id, new Uint8Array(await file.arrayBuffer()));
    const running = (await deps.service.status(id)).running;
    return context.json({ name, restartRequired: running });
  });
  app.delete("/v1/profiles/:id/extensions/:name", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const id = context.req.param("id");
    await requireRecord(id);
    assertProfileAllowed(identity, id);
    await deps.service.removeExtension(id, context.req.param("name")!);
    return context.json({ ok: true });
  });

  // Data plane reads.
  app.get("/v1/profiles/:id/logs", async (context) => {
    const identity = await deps.identify(context.req.raw);
    assertProfileAllowed(identity, context.req.param("id"));
    return context.text(await deps.service.logs(context.req.param("id")!));
  });
  app.get("/v1/profiles/:id/disk", async (context) => {
    const identity = await deps.identify(context.req.raw);
    assertProfileAllowed(identity, context.req.param("id"));
    return context.json(await deps.service.diskUsage(context.req.param("id")!));
  });
  app.get("/v1/profiles/:id/screenshot/version", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const record = await requireRecord(context.req.param("id")!);
    assertProfileAllowed(identity, context.req.param("id"));
    const version = deps.screenshotVersion
      ? await deps.screenshotVersion(record)
      : null;
    if (!version)
      throw new ApiError("FAILED_PRECONDITION", "profile is not running", "PROFILE_NOT_RUNNING");
    return context.json({ version });
  });
  app.get("/v1/profiles/:id/screenshot", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const record = await requireRecord(context.req.param("id")!);
    assertProfileAllowed(identity, context.req.param("id"));
    // Change-driven delivery: when the edition reports frame
    // versions, the version doubles as the ETag — a client that
    // already holds this frame gets a 304 and no bytes move.
    let version: string | null = null;
    if (deps.screenshotVersion) {
      version = await deps.screenshotVersion(record);
      const ifNoneMatch = context.req.header("if-none-match");
      if (
        version &&
        ifNoneMatch &&
        ifNoneMatch
          .split(",")
          .map((tag) => tag.trim().replace(/^W\//, "").replace(/^"|"$/g, ""))
          .includes(version)
      ) {
        return new Response(null, {
          status: 304,
          headers: { etag: `"${version}"` },
        });
      }
    }
    const bytes =
      context.req.query("variant") === "thumb" && deps.screenshotThumb
        ? await deps.screenshotThumb(record)
        : await deps.screenshot(record);
    if (!bytes)
      throw new ApiError("FAILED_PRECONDITION", "profile is not running", "PROFILE_NOT_RUNNING");
    const headers: Record<string, string> = { "content-type": "image/jpeg" };
    if (version) {
      headers["etag"] = `"${version}"`;
      headers["cache-control"] = "private, no-cache";
    }
    return new Response(bytes as unknown as BodyInit, { headers });
  });

  // Runtime insights (edition-provided operation store): the
  // per-profile operation stream + measured metrics. Unknown
  // values stay null — never invented.
  if (deps.operations) {
    const operations = deps.operations;
    // Client-reported stream events: the console's player posts
    // watch-stream disconnect episodes for its own profile. The
    // body is a closed wire shape (@veltab/contract); only the
    // sanitized event reaches the store. Any authenticated,
    // profile-scoped caller may report — watching is the viewer
    // role's whole job, and a drop on a viewer's stream is the
    // telemetry this exists for — but recording is telemetry,
    // never a command: a failed append answers the error and
    // the player treats it as best-effort.
    app.post("/v1/profiles/:id/stream-events", async (context) => {
      const identity = await deps.identify(context.req.raw);
      const id = context.req.param("id");
      await requireRecord(id);
      assertProfileAllowed(identity, id);
      const parsed = parseStreamEventBody(await readJson(context.req.raw));
      if (!parsed) {
        throw new ApiError(
          "INVALID_ARGUMENT",
          "kind must be streamDisconnect or streamRecovered, status ok or error, detail an object",
        );
      }
      const at = new Date().toISOString();
      await operations.record({
        id: `op_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        profileId: id,
        kind: parsed.kind,
        status: parsed.status,
        latencyMs: null,
        actor: identity.actor,
        detail: parsed.detail,
        at,
      });
      return context.json({ ok: true });
    });
    app.get("/v1/profiles/:id/operations", async (context) => {
      await deps.identify(context.req.raw);
      const id = context.req.param("id");
      await requireRecord(id);
      const requested = Number(context.req.query("limit") ?? 30);
      const limit = Number.isFinite(requested)
        ? Math.min(100, Math.max(1, Math.floor(requested)))
        : 30;
      const entries = await operations.list(id, limit);
      return context.json({
        operations: entries.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          status: entry.status,
          latencyMs: entry.latencyMs,
          actor: entry.actor,
          detail: entry.detail,
          at: entry.at,
        })),
      });
    });
    app.get("/v1/profiles/:id/metrics", async (context) => {
      await deps.identify(context.req.raw);
      const id = context.req.param("id");
      await requireRecord(id);
      // Measured status round-trip for the live status strip.
      let statusLatencyMs: number | null = null;
      let status: import("@veltab/browser").ProfileStatus | null = null;
      try {
        const started = Date.now();
        status = await deps.service.status(id);
        statusLatencyMs = Date.now() - started;
      } catch {
        statusLatencyMs = null;
      }
      let disk: { totalMb: number; cacheMb: number } | null = null;
      if (status?.running) {
        try {
          disk = await deps.service.diskUsage(id);
        } catch {
          disk = null;
        }
      }
      const dayAgo = Date.now() - 24 * 3600_000;
      const recent = (await operations.list(id, 1000)).filter(
        (entry) => Date.parse(entry.at) >= dayAgo,
      );
      let errors24h = 0;
      const latencies: number[] = [];
      for (const entry of recent) {
        if (entry.status === "error") errors24h += 1;
        if (typeof entry.latencyMs === "number") latencies.push(entry.latencyMs);
      }
      latencies.sort((a, b) => a - b);
      const avg =
        latencies.length > 0
          ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length)
          : null;
      const p95 =
        latencies.length > 0
          ? (latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] ?? null)
          : null;
      const now = Date.now();
      return context.json({
        profileId: id,
        state: status?.state ?? "stopped",
        startedAt: status?.startedAt ?? null,
        uptimeSeconds:
          status?.running && status.startedAt
            ? Math.max(0, Math.floor((now - Date.parse(status.startedAt)) / 1000))
            : null,
        statusLatencyMs,
        avgOperationLatencyMs: avg,
        p95OperationLatencyMs: p95,
        operationsLast24h: recent.length,
        operationsErrors24h: errors24h,
        disk,
        resources: deps.metricsResources?.() ?? null,
        sampledAt: new Date(now).toISOString(),
      });
    });
  }

  // Audit (edition-provided).
  if (deps.listAudit) {
    app.get("/v1/audit", async (context) => {
      await deps.identify(context.req.raw);
      const pageToken = new URL(context.req.raw.url).searchParams.get("page_token") ?? undefined;
      return context.json(await deps.listAudit!(pageToken));
    });
  }

  // Exit-IP geo detection through an optional proxy (open-source
  // narrows nothing; the cloud omits the hook).
  if (deps.geoDetect) {
    app.get("/v1/geo", async (context) => {
      const identity = await deps.identify(context.req.raw);
      requireOperate(identity);
      const url = new URL(context.req.raw.url);
      const proxy = url.searchParams.get("proxy");
      const force = url.searchParams.has("force");
      try {
        return context.json({ geo: await deps.geoDetect!(proxy, force) });
      } catch (error) {
        throw new ApiError(
          "UNAVAILABLE",
          error instanceof Error ? error.message : "geo detection failed",
          "GEO_DETECT_FAILED",
        );
      }
    });
  }

  // Whole-account backup (FPB1 encryption is an edition codec).
  app.post("/v1/backup:export", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const body = await readJson(context.req.raw);
    const password = typeof body["password"] === "string" ? body["password"] : "";
    const archive = await deps.service.backup();
    const bytes =
      password && deps.backupCodec ? await deps.backupCodec.encrypt(archive, password) : archive;
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="veltab-backup.bin"',
      },
    });
  });
  app.post("/v1/backup:import", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const form = await context.req.raw.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("INVALID_ARGUMENT", "multipart field file is required");
    }
    const password = String(form.get("password") ?? "");
    const overwrite = String(form.get("overwrite") ?? "false") === "true";
    let data: Uint8Array<ArrayBufferLike> = new Uint8Array(await file.arrayBuffer());
    if (deps.backupCodec) {
      try {
        data = await deps.backupCodec.decrypt(data, password);
      } catch (error) {
        // A wrong or missing password on an encrypted archive is a
        // client error with the codec's explicit message, not a 500.
        throw new ApiError(
          "INVALID_ARGUMENT",
          error instanceof Error ? error.message : "backup decryption failed",
          "BACKUP_DECRYPT_FAILED",
        );
      }
    }
    const result = await deps.service.restore(data, { overwrite });
    return context.json({
      restored: result.restored.length,
      skipped: result.skipped.length,
    });
  });

  app.get("/v1/platform", async (context) => {
    await deps.identify(context.req.raw);
    return context.json({
      defaultEngine: await deps.platformDefaultEngine(),
      defaults: DEFAULTS,
    });
  });

  return app;
}

/** Dispatch one :verb custom method (AIP-136 style). */
async function dispatchVerb(
  verb: string,
  id: string,
  request: Request,
  context: { json: (body: unknown, status?: number) => Response },
  deps: ProfileRouteDeps,
): Promise<Response> {
  const identity = await deps.identify(request);
  const record = await deps.service.get(id);
  if (!record) throw new ApiError("NOT_FOUND", "profile not found", "PROFILE_NOT_FOUND");
  assertProfileAllowed(identity, id);
  const body = await readJson(request);
  switch (verb) {
    case "start": {
      requireOperate(identity);
      if (typeof body["startUrl"] === "string" && body["startUrl"]) {
        await deps.service.update(id, { startUrl: String(body["startUrl"]) });
      }
      await deps.service.start(id);
      deps.notify?.("profile_started", record);
      return context.json({});
    }
    case "stop": {
      requireOperate(identity);
      await deps.service.stop(id);
      deps.notify?.("profile_stopped", record);
      return context.json({});
    }
    case "clone": {
      requireOperate(identity);
      const clone = await deps.service.clone(id, String(body["name"] ?? ""));
      return context.json({ profile: deps.toResource(clone) }, 201);
    }
    case "calibrate": {
      requireOperate(identity);
      const result = await deps.service.calibrate(id);
      return context.json({ changed: result.changed, geo: result.geo });
    }
    case "selfcheck": {
      const checks = await deps.selfcheck(record);
      return context.json({ checks });
    }
    case "proxyCheck": {
      return context.json(await deps.proxyCheck(record));
    }
    case "cleanCache": {
      requireOperate(identity);
      return context.json(await deps.service.cleanCache(id));
    }
    case "takeoverUrl": {
      const mode = body["mode"] === "control" ? "control" : "watch";
      const session = await deps.takeoverUrl(record, identity, mode);
      return context.json(session);
    }
    case "lease": {
      const action = String(body["action"] ?? "");
      const holder = identity.actor;
      if (action === "acquire" || action === "control") {
        requireOperate(identity);
        const force = Boolean(body["force"]);
        const result = deps.service.lease.acquire(id, holder, force);
        if (!result.acquired) {
          throw new ApiError(
            "FAILED_PRECONDITION",
            `lease held by ${result.holder === holder ? "you" : "another holder"}`,
            "LEASE_HELD",
          );
        }
        if (force) deps.notify?.("lease_force_acquired", record);
        deps.profileChanged?.(id);
        return context.json(deps.service.lease.snapshot(id));
      }
      if (action === "heartbeat") {
        deps.service.lease.heartbeat(id, holder);
        return context.json(deps.service.lease.snapshot(id));
      }
      if (action === "release") {
        deps.service.lease.release(id, holder, Boolean(body["force"]));
        deps.profileChanged?.(id);
        return context.json(deps.service.lease.snapshot(id));
      }
      if (action === "watch") {
        deps.service.lease.watch(id, String(body["watcherId"] ?? holder));
        return context.json(deps.service.lease.snapshot(id));
      }
      return context.json(deps.service.lease.snapshot(id));
    }
    case "snapshot": {
      requireOperate(identity);
      const name = await deps.service.createSnapshot(id, String(body["label"] ?? "manual"));
      return context.json({ name });
    }
    case "restore": {
      requireOperate(identity);
      await deps.service.restoreSnapshot(id, String(body["snapshotId"] ?? body["name"] ?? ""));
      return context.json({});
    }
    default:
      throw new ApiError("NOT_FOUND", `unknown verb ${verb}`);
  }
}
