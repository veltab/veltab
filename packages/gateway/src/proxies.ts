/**
 * The /v1 proxy-library routes: a standalone proxy inventory with
 * CRUD, connectivity tests through the edition exit probe, and
 * bind/unbind onto profiles. Mounted by createBrowserGateway only
 * when the edition injects ProxyLibraryDeps (store + at-rest codec
 * + probe); the wire shape matches the hosted edition's /v1/proxies
 * so the shared console runs unchanged against both.
 *
 * Credentials never leave the server: records hold only the
 * edition-encrypted URI, resources expose hasAuth instead of any
 * credential field, and binding resolves the URI server-side into
 * the profile record (through BrowserService.update, so the
 * running-profile rules for proxy changes apply unchanged).
 */

import { Hono } from "hono";
import {
  isPrivateProxyHost,
  PROXY_PROTOCOLS,
  type BrowserService,
  type ProfileRecord,
} from "@veltab/browser";
import { ApiError } from "./errors";
import type { GatewayIdentity } from "./index";

/** One stored proxy-library entry (edition persistence shape). */
export interface ProxyRecord {
  id: string;
  displayName: string;
  protocol: string;
  host: string;
  port: number;
  region: string | null;
  note: string;
  /** Full proxy URI, encrypted at rest by the edition codec. */
  encryptedUri: string;
  status: "unknown" | "ok" | "failed";
  latencyMs: number | null;
  /** ISO timestamp of the last connectivity test. */
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Edition persistence for proxy-library entries. */
export interface ProxyStore {
  list(): Promise<ProxyRecord[]>;
  get(id: string): Promise<ProxyRecord | null>;
  add(record: ProxyRecord): Promise<void>;
  update(record: ProxyRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface ProxyGeoResult {
  ip?: string;
  country?: string;
  city?: string;
  timezone?: string;
  lang?: string;
}

/**
 * Edition ports for the proxy library. Storage and cryptography
 * are edition concerns (the gateway never touches node:*), so the
 * edition injects them; editions that omit the whole object simply
 * do not serve /v1/proxies.
 */
export interface ProxyLibraryDeps {
  store: ProxyStore;
  /** Encrypt a plaintext proxy URI for at-rest storage (edition codec). */
  encryptUri(plaintext: string): Promise<string>;
  /** Decrypt a stored URI; null when it cannot be decrypted. */
  decryptUri(stored: string): Promise<string | null>;
  /** Exit-IP probe through a proxy URI (edition geo mechanism). */
  detect(proxyUri: string): Promise<ProxyGeoResult>;
  /**
   * Edition SSRF/private-host policy for a candidate URI; throws
   * when the target is not allowed. When omitted, literal private
   * hosts are rejected outright (the hosted edition's rule); the
   * self-hosted edition injects its operator opt-in policy here.
   */
  assertProxyAllowed?(proxyUri: string): Promise<void>;
  /** Audit writer (edition log); omit where absent. */
  recordAudit?(actor: string, action: string, detail?: string | null): Promise<void>;
  /** Id factory (edition entropy); defaults to prx_<uuid>. */
  newId?(): string;
  /** Clock; defaults to the wall clock. */
  now?(): Date;
}

/** The deps proxyRoutes needs: the profile-route deps plus the library ports. */
export interface ProxyRouteDeps {
  service: BrowserService;
  identify(request: Request): Promise<GatewayIdentity>;
  proxies: ProxyLibraryDeps;
}

const NOTE_MAX = 500;
const REGION_MAX = 120;
const AUTH_MAX = 255;
const PROXY_LIMIT = 200;
const BATCH_TEST_MAX = 50;
const SCHEMES = PROXY_PROTOCOLS.map((protocol) => protocol.scheme);

function invalidField(message: string): ApiError {
  return new ApiError("INVALID_ARGUMENT", message);
}

function proxyNotFound(id: string): ApiError {
  return new ApiError("NOT_FOUND", `Proxy "${id}" not found`, "PROXY_NOT_FOUND");
}

function validDisplayName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 120) {
    throw invalidField("displayName must be 1-120 characters.");
  }
  return value.trim();
}

function validProtocol(value: unknown): string {
  if (typeof value !== "string" || !SCHEMES.includes(value.toLowerCase())) {
    throw invalidField(`protocol must be one of: ${SCHEMES.join(", ")}.`);
  }
  return value.toLowerCase();
}

function validHost(value: unknown): string {
  if (typeof value !== "string") throw invalidField("host is required.");
  const host = value.trim().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host.length > 253 ||
    /[\s/@?#\\]/.test(host) ||
    (host.includes(":") && !/^[0-9a-f:.]+$/i.test(host))
  ) {
    throw invalidField("host must be a hostname or IP address.");
  }
  return host;
}

function validPort(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw invalidField("port must be an integer between 1 and 65535.");
  }
  return value;
}

function validOptionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > max) {
    throw invalidField(`${field} must be at most ${max} characters.`);
  }
  return value.trim() || null;
}

function validOptionalSecret(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > AUTH_MAX) {
    throw invalidField(`${field} must be at most ${AUTH_MAX} characters.`);
  }
  return value;
}

function buildProxyUri(input: {
  protocol: string;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
}): string {
  if (input.protocol === "socks4" && (input.username || input.password)) {
    throw invalidField("socks4 proxies do not support username/password.");
  }
  const host = input.host.includes(":") ? `[${input.host}]` : input.host;
  let auth = "";
  if (input.username || input.password) {
    const user = encodeURIComponent(input.username ?? "");
    const pass = encodeURIComponent(input.password ?? "");
    auth = `${user}${pass ? `:${pass}` : ""}@`;
  }
  return `${input.protocol}://${auth}${host}:${input.port}`;
}

interface UriParts {
  protocol: string;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
}

function parseProxyParts(uri: string, fallbackPort = 1080): UriParts {
  const parsed = new URL(uri);
  const protocol = parsed.protocol.replace(/:$/, "").toLowerCase();
  let username: string | null = null;
  let password: string | null = null;
  try {
    username = parsed.username ? decodeURIComponent(parsed.username) : null;
    password = parsed.password ? decodeURIComponent(parsed.password) : null;
  } catch {
    username = parsed.username || null;
    password = parsed.password || null;
  }
  return {
    protocol,
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : fallbackPort,
    username,
    password,
  };
}

/**
 * Resolve a library entry to its plaintext URI for profile
 * create/patch (the caller asked to bind it). Throws
 * INVALID_ARGUMENT/PROXY_NOT_FOUND for an unknown id.
 */
export async function resolveLibraryProxyUri(
  deps: ProxyLibraryDeps,
  proxyId: string,
): Promise<string> {
  const row = await deps.store.get(proxyId);
  if (!row) {
    throw new ApiError("INVALID_ARGUMENT", `proxy "${proxyId}" does not exist`, "PROXY_NOT_FOUND");
  }
  const uri = await deps.decryptUri(row.encryptedUri);
  if (!uri) {
    throw new ApiError("INTERNAL", "proxy URI could not be decrypted");
  }
  return uri;
}

/** The wire shape of one proxy-library entry (credentials never included). */
export function proxyResource(
  row: ProxyRecord,
  bound: { id: string; displayName: string; state: string }[] = [],
  hasAuth = false,
) {
  return {
    name: `proxies/${row.id}`,
    id: row.id,
    displayName: row.displayName,
    protocol: row.protocol,
    host: row.host,
    port: row.port,
    address: `${row.host}:${row.port}`,
    region: row.region ?? null,
    note: row.note,
    hasAuth,
    status: row.status,
    latencyMs: row.latencyMs ?? null,
    lastCheckedAt: row.lastCheckedAt ?? null,
    lastError: row.lastError ?? null,
    profiles: bound,
    createTime: row.createdAt,
    updateTime: row.updatedAt,
  };
}

async function boundProfilesOf(
  service: BrowserService,
  rows: ProxyRecord[],
): Promise<Map<string, { id: string; displayName: string; state: string }[]>> {
  const map = new Map<string, { id: string; displayName: string; state: string }[]>();
  if (rows.length === 0) return map;
  const wanted = new Set(rows.map((row) => row.id));
  const statuses = await service.statuses();
  for (const status of statuses) {
    const record: ProfileRecord = status.record;
    if (!record.proxyId || !wanted.has(record.proxyId)) continue;
    const list = map.get(record.proxyId) ?? [];
    list.push({
      id: record.id,
      displayName: record.displayName,
      state: status.state,
    });
    map.set(record.proxyId, list);
  }
  return map;
}

async function proxyHasAuth(lib: ProxyLibraryDeps, row: ProxyRecord): Promise<boolean> {
  const uri = await lib.decryptUri(row.encryptedUri).catch(() => null);
  if (!uri) return false;
  const parts = parseProxyParts(uri);
  return Boolean(parts.username || parts.password);
}

/**
 * The full proxy-library list in wire shape — the GET /v1/proxies
 * body. Shared with the MCP veltab_list_proxies tool so both
 * surfaces describe the library identically.
 */
export async function listProxyResources(deps: ProxyRouteDeps) {
  const rows = (await deps.proxies.store.list()).sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
  );
  const map = await boundProfilesOf(deps.service, rows);
  const auths = await Promise.all(rows.map((row) => proxyHasAuth(deps.proxies, row)));
  return {
    proxies: rows.map((row, index) =>
      proxyResource(row, map.get(row.id) ?? [], auths[index] ?? false),
    ),
  };
}

export function proxyRoutes(deps: ProxyRouteDeps): Hono {
  const app = new Hono();
  const lib = deps.proxies;
  const now = () => (lib.now ? lib.now() : new Date());
  const newId = () => (lib.newId ? lib.newId() : `prx_${crypto.randomUUID().replaceAll("-", "")}`);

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

  async function audit(
    identity: GatewayIdentity,
    action: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await lib.recordAudit?.(identity.actor, action, JSON.stringify(detail));
  }

  /** Edition private-host policy (or the structural default). */
  async function assertAllowed(uri: string, host: string): Promise<void> {
    if (lib.assertProxyAllowed) {
      try {
        await lib.assertProxyAllowed(uri);
      } catch (error) {
        throw invalidField(error instanceof Error ? error.message : "proxy host is not allowed");
      }
      return;
    }
    if (isPrivateProxyHost(host)) {
      throw invalidField("host must be a public address.");
    }
  }

  async function boundProfiles(rows: ProxyRecord[]) {
    return boundProfilesOf(deps.service, rows);
  }

  async function hasAuth(row: ProxyRecord): Promise<boolean> {
    return proxyHasAuth(lib, row);
  }

  async function resourceWithBound(row: ProxyRecord) {
    const map = await boundProfiles([row]);
    return proxyResource(row, map.get(row.id) ?? [], await hasAuth(row));
  }

  async function getProxy(id: string): Promise<ProxyRecord> {
    const row = await lib.store.get(id);
    if (!row) throw proxyNotFound(id);
    return row;
  }

  /** Profiles bound to a proxy, with their live records. */
  async function boundRecords(proxyId: string): Promise<ProfileRecord[]> {
    const all = await deps.service.list();
    return all.filter((record) => record.proxyId === proxyId);
  }

  /**
   * Binding changes ride the profile update channel: a running
   * bound profile rejects proxy changes (PROFILE_RUNNING), so a
   * library mutation that would rewrite bound profiles fails
   * before anything is persisted.
   */
  async function assertBoundStopped(proxyId: string): Promise<ProfileRecord[]> {
    const bound = await boundRecords(proxyId);
    if (bound.length === 0) return bound;
    const statuses = await deps.service.statuses();
    const running = new Set(
      statuses.filter((status) => status.running).map((status) => status.record.id),
    );
    if (bound.some((record) => running.has(record.id))) {
      throw new ApiError(
        "FAILED_PRECONDITION",
        "stop the profile to change this setting",
        "PROFILE_RUNNING",
      );
    }
    return bound;
  }

  async function testOne(row: ProxyRecord): Promise<ProxyRecord> {
    const startedMs = Date.now();
    const at = now().toISOString();
    let updated: ProxyRecord;
    try {
      const uri = await lib.decryptUri(row.encryptedUri);
      if (!uri) throw new Error("proxy URI could not be decrypted");
      const geo = await lib.detect(uri);
      const region = row.region || [geo.country, geo.city].filter(Boolean).join(" · ") || null;
      updated = {
        ...row,
        status: "ok",
        latencyMs: Date.now() - startedMs,
        lastCheckedAt: at,
        lastError: null,
        region,
        updatedAt: at,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "proxy check failed";
      updated = {
        ...row,
        status: "failed",
        latencyMs: Date.now() - startedMs,
        lastCheckedAt: at,
        lastError: message.slice(0, 200),
        updatedAt: at,
      };
    }
    await lib.store.update(updated);
    return updated;
  }

  app.get("/v1/proxies", async (context) => {
    await deps.identify(context.req.raw);
    return context.json(await listProxyResources(deps));
  });

  app.post("/v1/proxies", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const body = await readJson(context.req.raw);
    const existing = await lib.store.list();
    if (existing.length >= PROXY_LIMIT) {
      throw new ApiError(
        "RESOURCE_EXHAUSTED",
        "Each account can store at most 200 proxies.",
        "PROXY_LIMIT_EXCEEDED",
      );
    }
    const displayName = validDisplayName(body["displayName"] ?? body["name"]);
    const protocol = validProtocol(body["protocol"]);
    const host = validHost(body["host"]);
    const port = validPort(body["port"]);
    const username = validOptionalSecret(body["username"], "username");
    const password = validOptionalSecret(body["password"], "password");
    const region = validOptionalText(body["region"], "region", REGION_MAX);
    let note = "";
    if (body["note"] !== undefined && body["note"] !== null) {
      if (typeof body["note"] !== "string" || body["note"].length > NOTE_MAX) {
        throw invalidField(`note must be at most ${NOTE_MAX} characters.`);
      }
      note = body["note"];
    }
    const uri = buildProxyUri({ protocol, host, port, username, password });
    await assertAllowed(uri, host);
    const at = now().toISOString();
    const row: ProxyRecord = {
      id: newId(),
      displayName,
      protocol,
      host,
      port,
      region,
      note,
      encryptedUri: await lib.encryptUri(uri),
      status: "unknown",
      latencyMs: null,
      lastCheckedAt: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
    };
    await lib.store.add(row);
    await audit(identity, "proxy_create", {
      proxyId: row.id,
      address: `${host}:${port}`,
      protocol,
    });
    return context.json({ ...proxyResource(row), hasAuth: Boolean(username || password) }, 201);
  });

  app.patch("/v1/proxies/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const row = await getProxy(context.req.param("id"));
    const body = await readJson(context.req.raw);
    const currentUri =
      (await lib.decryptUri(row.encryptedUri).catch(() => null)) ??
      buildProxyUri({
        protocol: row.protocol,
        host: row.host,
        port: row.port,
        username: null,
        password: null,
      });
    const current = parseProxyParts(currentUri, row.port);
    const nextProtocol =
      body["protocol"] !== undefined ? validProtocol(body["protocol"]) : row.protocol;
    const nextHost = body["host"] !== undefined ? validHost(body["host"]) : row.host;
    const nextPort = body["port"] !== undefined ? validPort(body["port"]) : row.port;
    const nextUsername =
      body["username"] !== undefined
        ? validOptionalSecret(body["username"], "username")
        : current.username;
    const nextPassword =
      body["password"] !== undefined
        ? validOptionalSecret(body["password"], "password")
        : current.password;
    const connectionChanged =
      nextProtocol !== row.protocol ||
      nextHost !== row.host ||
      nextPort !== row.port ||
      nextUsername !== current.username ||
      nextPassword !== current.password;
    const next: ProxyRecord = { ...row, updatedAt: now().toISOString() };
    if (body["displayName"] !== undefined || body["name"] !== undefined) {
      next.displayName = validDisplayName(body["displayName"] ?? body["name"]);
    }
    if (body["region"] !== undefined) {
      next.region = validOptionalText(body["region"], "region", REGION_MAX);
    }
    if (body["note"] !== undefined) {
      if (typeof body["note"] !== "string" || body["note"].length > NOTE_MAX) {
        throw invalidField(`note must be at most ${NOTE_MAX} characters.`);
      }
      next.note = body["note"];
    }
    const nextUri = buildProxyUri({
      protocol: nextProtocol,
      host: nextHost,
      port: nextPort,
      username: nextUsername,
      password: nextPassword,
    });
    if (connectionChanged) {
      await assertAllowed(nextUri, nextHost);
      next.protocol = nextProtocol;
      next.host = nextHost;
      next.port = nextPort;
      next.encryptedUri = await lib.encryptUri(nextUri);
      next.status = "unknown";
      next.latencyMs = null;
      next.lastCheckedAt = null;
      next.lastError = null;
    } else if (body["username"] !== undefined || body["password"] !== undefined) {
      // Credential fields sent explicitly with the same values:
      // keep the encrypted URI fresh (no-op when unchanged).
      next.encryptedUri = await lib.encryptUri(nextUri);
    }
    if (connectionChanged) {
      // Propagate through the profile update channel first; the
      // proxy row is only saved once every bound profile took the
      // new URI (a running bound profile rejects the whole patch).
      const bound = await assertBoundStopped(row.id);
      for (const profile of bound) {
        await deps.service.update(profile.id, {
          proxyUri: nextUri,
          proxyId: row.id,
        });
      }
    }
    await lib.store.update(next);
    await audit(identity, "proxy_update", { proxyId: row.id });
    return context.json(await resourceWithBound(next));
  });

  app.delete("/v1/proxies/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const row = await getProxy(context.req.param("id"));
    const bound = await assertBoundStopped(row.id);
    for (const profile of bound) {
      await deps.service.update(profile.id, { proxyUri: null, proxyId: null });
    }
    await lib.store.remove(row.id);
    await audit(identity, "proxy_delete", {
      proxyId: row.id,
      unbound: bound.length,
    });
    return context.json({});
  });

  // Real connectivity + exit probe through the edition geo path;
  // each test records latency and status on the resource.
  app.post("/v1/proxies:batchTest", async (context) => {
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const body = await readJson(context.req.raw);
    let rows: ProxyRecord[];
    if (Array.isArray(body["ids"]) && body["ids"].length > 0) {
      const ids = body["ids"].filter((id: unknown): id is string => typeof id === "string");
      if (ids.length > BATCH_TEST_MAX) {
        throw new ApiError("INVALID_ARGUMENT", "At most 50 proxies can be tested at once.");
      }
      rows = [];
      for (const id of ids) {
        const row = await lib.store.get(id);
        if (row) rows.push(row);
      }
    } else {
      rows = (await lib.store.list()).sort((a, b) =>
        a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
      );
    }
    if (rows.length > BATCH_TEST_MAX) {
      throw new ApiError("INVALID_ARGUMENT", "At most 50 proxies can be tested at once.");
    }
    const tested: ProxyRecord[] = new Array(rows.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, rows.length) }, async () => {
      while (cursor < rows.length) {
        const index = cursor++;
        tested[index] = await testOne(rows[index]!);
      }
    });
    await Promise.all(workers);
    const map = await boundProfiles(tested);
    const auths = await Promise.all(tested.map((row) => hasAuth(row)));
    return context.json({
      results: tested.map((row, index) =>
        proxyResource(row, map.get(row.id) ?? [], auths[index] ?? false),
      ),
    });
  });

  app.post("/v1/proxies/:action", async (context) => {
    const [proxyId, verb] = context.req.param("action").split(":");
    if (!proxyId || (verb !== "test" && verb !== "bind" && verb !== "unbind")) {
      throw new ApiError("NOT_FOUND", "proxy action not found");
    }
    const identity = await deps.identify(context.req.raw);
    requireOperate(identity);
    const row = await getProxy(proxyId);
    if (verb === "test") {
      const tested = await testOne(row);
      await audit(identity, "proxy_test", {
        proxyId: row.id,
        ok: tested.status === "ok",
        latencyMs: tested.latencyMs,
      });
      return context.json(await resourceWithBound(tested));
    }
    const body = await readJson(context.req.raw);
    const profileId = body["profileId"];
    if (typeof profileId !== "string" || !profileId) {
      throw invalidField("profileId is required.");
    }
    const profile = await deps.service.get(profileId);
    if (!profile) {
      throw new ApiError("NOT_FOUND", "profile not found", "PROFILE_NOT_FOUND");
    }
    if (verb === "bind") {
      const uri = await lib.decryptUri(row.encryptedUri);
      if (!uri) {
        throw new ApiError("INTERNAL", "proxy URI could not be decrypted");
      }
      await deps.service.update(profile.id, { proxyUri: uri, proxyId: row.id });
      await audit(identity, "proxy_bind", {
        proxyId: row.id,
        profileId: profile.id,
      });
    } else {
      if (profile.proxyId !== row.id) {
        throw new ApiError(
          "FAILED_PRECONDITION",
          "This browser is not bound to that proxy.",
          "PROXY_NOT_BOUND",
        );
      }
      await deps.service.update(profile.id, { proxyUri: null, proxyId: null });
      await audit(identity, "proxy_unbind", {
        proxyId: row.id,
        profileId: profile.id,
      });
    }
    return context.json(await resourceWithBound(row));
  });

  return app;
}
