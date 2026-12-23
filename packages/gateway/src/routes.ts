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
import { DEFAULTS, type ProfileResource } from "@veltab/contract";
import type { BrowserService } from "@veltab/browser";
import { ApiError, errorBodyOf } from "./errors";
import type { GatewayIdentity } from "./index";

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
  /** Self-check for a running profile (edition checks). */
  selfcheck(record: import("@veltab/browser").ProfileRecord): Promise<
    { name: string; status: string; detail: string }[]
  >;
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
  geoDetect?(proxy: string | null, force: boolean): Promise<{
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
      (max, row) => (row.record.updatedAt ?? "") > max ? row.record.updatedAt ?? "" : max,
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
    const record = await deps.service.create({
      displayName: String(body["displayName"] ?? body["name"] ?? ""),
      timezone: String(body["timezone"] ?? "auto"),
      language: String(body["language"] ?? "auto"),
      proxyUri: typeof body["proxyUri"] === "string" ? body["proxyUri"] : undefined,
      engine: typeof body["engine"] === "string" ? body["engine"] : undefined,
      platform: typeof body["platform"] === "string" ? body["platform"] : undefined,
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
    await deps.identify(context.req.raw);
    const id = context.req.param("id");
    const record = await requireRecord(id);
    const status = await deps.service.status(id);
    return context.json({ profile: deps.toResource(record, status) });
  });

  app.patch("/v1/profiles/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const id = context.req.param("id");
    await requireRecord(id);
    const body = await readJson(context.req.raw);
    const record = await deps.service.update(id, {
      ...(body["displayName"] !== undefined ? { displayName: String(body["displayName"]) } : {}),
      ...(body["timezone"] !== undefined ? { timezone: String(body["timezone"]) } : {}),
      ...(body["language"] !== undefined ? { language: String(body["language"]) } : {}),
      ...(body["proxyUri"] !== undefined
        ? { proxyUri: body["proxyUri"] === null ? null : String(body["proxyUri"]) }
        : {}),
      ...(body["tags"] !== undefined && Array.isArray(body["tags"]) ? { tags: body["tags"] as string[] } : {}),
      ...(body["startUrl"] !== undefined
        ? { startUrl: body["startUrl"] === null ? null : String(body["startUrl"]) }
        : {}),
      ...(body["platform"] !== undefined ? { platform: String(body["platform"]) } : {}),
      ...(body["screen"] !== undefined ? { screenOverride: String(body["screen"]) } : {}),
      ...(body["cameraPassthrough"] !== undefined
        ? { cameraPassthrough: Boolean(body["cameraPassthrough"]) }
        : {}),
      ...(body["idleStopMinutes"] !== undefined
        ? { idleStopMinutes: body["idleStopMinutes"] === null ? null : Number(body["idleStopMinutes"]) }
        : {}),
      ...(body["autoSnapshotHours"] !== undefined
        ? { autoSnapshotHours: body["autoSnapshotHours"] === null ? null : Number(body["autoSnapshotHours"]) }
        : {}),
      ...(body["resident"] !== undefined ? { resident: Boolean(body["resident"]) } : {}),
      ...(body["pinned"] !== undefined ? { pinned: Boolean(body["pinned"]) } : {}),
    });
    return context.json({ profile: deps.toResource(record) });
  });

  app.delete("/v1/profiles/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const id = context.req.param("id");
    await requireRecord(id);
    const deleteData = new URL(context.req.raw.url).searchParams.get("deleteData") !== "false";
    await deps.service.remove(id, { deleteData });
    return context.json({});
  });

  // Custom methods (AIP-136): the segment carries "<id>:<verb>"
  // (Hono cannot hold two parameters in one segment).
  const VERBS = new Set([
    "start", "stop", "clone", "calibrate", "selfcheck", "proxyCheck",
    "cleanCache", "takeoverUrl", "lease", "snapshot", "restore",
  ]);
  app.post("/v1/profiles/:segment", async (context) => {
    const segment = context.req.param("segment")!;
    const index = segment.lastIndexOf(":");
    const verb = index === -1 ? "" : segment.slice(index + 1);
    const id = index === -1 ? "" : segment.slice(0, index);
    if (!VERBS.has(verb) || id === "") {
      throw new ApiError("NOT_FOUND", "unknown profile method");
    }
    return dispatchVerb(verb, id, context.req.raw, context, deps);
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
    await deps.identify(context.req.raw);
    const id = context.req.param("id");
    await requireRecord(id);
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
    await deps.service.deleteSnapshot(context.req.param("id")!, context.req.param("sid")!);
    return context.json({});
  });

  // Extensions.
  app.get("/v1/profiles/:id/extensions", async (context) => {
    await deps.identify(context.req.raw);
    const id = context.req.param("id");
    await requireRecord(id);
    return context.json({ extensions: await deps.service.listExtensions(id) });
  });
  app.post("/v1/profiles/:id/extensions", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const id = context.req.param("id");
    const record = await requireRecord(id);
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
    await deps.service.removeExtension(id, context.req.param("name")!);
    return context.json({ ok: true });
  });

  // Data plane reads.
  app.get("/v1/profiles/:id/logs", async (context) => {
    await deps.identify(context.req.raw);
    return context.text(await deps.service.logs(context.req.param("id")!));
  });
  app.get("/v1/profiles/:id/disk", async (context) => {
    await deps.identify(context.req.raw);
    return context.json(await deps.service.diskUsage(context.req.param("id")!));
  });
  app.get("/v1/profiles/:id/screenshot", async (context) => {
    await deps.identify(context.req.raw);
    const record = await requireRecord(context.req.param("id")!);
    const bytes = await deps.screenshot(record);
    if (!bytes) throw new ApiError("FAILED_PRECONDITION", "profile is not running", "PROFILE_NOT_RUNNING");
    return new Response(bytes as unknown as BodyInit, {
      headers: { "content-type": "image/jpeg" },
    });
  });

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
      password && deps.backupCodec
        ? await deps.backupCodec.encrypt(archive, password)
        : archive;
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
      data = await deps.backupCodec.decrypt(data, password);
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
