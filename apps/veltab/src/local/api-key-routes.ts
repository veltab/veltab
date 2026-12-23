/**
 * The /v1/apiKeys routes for the self-hosted server: the local
 * counterpart of the cloud api-keys routes, same wire shape
 * (resource fields, scope names, error reasons) over the local
 * JSON key store. Key management requires an admin identity —
 * the admin session, the bootstrap API_KEY, or a manage-scope
 * managed key.
 */

import { Hono, type Context, type Next } from "hono";
import { ApiError, errorBodyOf } from "@veltab/gateway";
import type { Role } from "./auth";
import { ApiKeyStore, apiKeySourceLabel, type ApiKeyRecord } from "./api-keys";

/**
 * Usage accounting middleware: every request authenticated by a
 * managed API key counts toward its 24h call/error stats. Session
 * and bootstrap-key traffic is not metered (cloud parity: usage
 * rows exist per managed key only). Accounting never breaks the
 * request it measures.
 */
export function apiKeyUsageMiddleware(store: ApiKeyStore) {
  return async (context: Context, next: Next): Promise<void> => {
    const record = store.peekBearer(context.req.raw.headers);
    if (!record) {
      await next();
      return;
    }
    const source = apiKeySourceLabel(context.req.raw.headers);
    try {
      await next();
    } catch (error) {
      store.recordUsage(record.id, source, true);
      throw error;
    }
    store.recordUsage(record.id, source, context.res.status >= 400);
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ApiKeyRouteDeps {
  store: ApiKeyStore;
  /** Edition identity (throws UNAUTHENTICATED when absent). */
  identify(request: Request): Promise<{ role: string; actor: string }>;
  /** Existing profile ids, for scope validation. */
  listProfileIds(): Promise<string[]>;
  /** Audit sink (actor, action, metadata). */
  recordAudit(actor: string, action: string, metadata: Record<string, unknown>): Promise<void>;
}

type Scope = "read" | "write" | "manage";

function scopeOf(role: Role): Scope {
  return role === "viewer" ? "read" : role === "admin" ? "manage" : "write";
}

function apiKeyResource(row: ApiKeyRecord, usage?: { calls: number; errors: number }) {
  const expired = Boolean(row.expiresAt && Date.parse(row.expiresAt) <= Date.now());
  const revoked = Boolean(row.revokedAt);
  const calls = usage?.calls ?? 0;
  return {
    name: `apiKeys/${row.id}`,
    displayName: row.displayName,
    role: row.role,
    scope: scopeOf(row.role),
    prefix: row.prefix,
    profileIds: row.profileIds,
    expiresAt: row.expiresAt,
    expireTime: row.expiresAt ?? undefined,
    lastUsedAt: row.lastUsedAt,
    lastUsedTime: row.lastUsedAt ?? undefined,
    revokeTime: row.revokedAt ?? undefined,
    createTime: row.createdAt,
    calls24h: calls,
    successRate: calls > 0 ? Math.round((1 - (usage?.errors ?? 0) / calls) * 1000) / 10 : null,
    state: revoked ? "revoked" : expired ? "expired" : "active",
  };
}

function invalid(message: string): ApiError {
  return new ApiError("INVALID_ARGUMENT", message);
}

function validDisplayName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 120) {
    throw invalid("displayName must be 1-120 characters.");
  }
  return value.trim();
}

function roleFromBody(body: Record<string, unknown>): Role | undefined {
  let role: Role | undefined;
  const scope = body["scope"];
  if (scope !== undefined) {
    if (scope !== "read" && scope !== "write" && scope !== "manage") {
      throw invalid('scope must be "read", "write" or "manage".');
    }
    role = scope === "read" ? "viewer" : scope === "manage" ? "admin" : "operator";
  }
  const roleInput = body["role"];
  if (roleInput !== undefined) {
    if (!["admin", "operator", "viewer"].includes(String(roleInput))) {
      throw invalid("role must be admin, operator or viewer.");
    }
    role = roleInput as Role;
  }
  return role;
}

function expiryFromDays(value: unknown, now: number): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3650) {
    throw invalid("expiresInDays must be an integer between 1 and 3650 or null.");
  }
  return new Date(now + value * DAY_MS);
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => "");
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid("JSON body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw invalid("JSON body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export function apiKeyRoutes(deps: ApiKeyRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, context) => {
    const body = errorBodyOf(error);
    return context.json({ error: body }, body.code as 500);
  });

  const requireAdminCaller = async (request: Request) => {
    const caller = await deps.identify(request);
    if (caller.role !== "admin") {
      throw new ApiError("PERMISSION_DENIED", "Admin role required.");
    }
    return caller;
  };

  /** Validate the selected browser ids exist on this server. */
  async function validProfileIds(value: unknown): Promise<string[]> {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 80) {
      throw invalid("profileIds must be an array of at most 80 browser ids.");
    }
    const ids = [
      ...new Set(
        value.map((id) => {
          if (typeof id !== "string" || !id) {
            throw invalid("profileIds must be an array of browser ids.");
          }
          return id;
        }),
      ),
    ];
    if (ids.length === 0) return [];
    const existing = new Set(await deps.listProfileIds());
    const missing = ids.filter((id) => !existing.has(id));
    if (missing.length > 0) {
      throw new ApiError(
        "INVALID_ARGUMENT",
        "profileIds must match your browsers.",
        "PROFILE_NOT_FOUND",
        { ids: missing.join(",") },
      );
    }
    return ids;
  }

  app.post("/v1/apiKeys", async (context) => {
    const caller = await requireAdminCaller(context.req.raw);
    const body = await readJsonObject(context.req.raw);
    const displayName =
      body.displayName === undefined ? "API key" : validDisplayName(body.displayName);
    const role = roleFromBody(body) ?? "operator";
    const expiresAt = expiryFromDays(body.expiresInDays, Date.now()) ?? null;
    const profileIds = await validProfileIds(body.profileIds);
    const { record, plaintext } = deps.store.create({
      displayName,
      role,
      profileIds,
      expiresAt,
    });
    await deps.recordAudit(caller.actor, "api_key_create", {
      keyId: record.id,
      role,
      profileIds,
    });
    return context.json(
      {
        ...apiKeyResource(record),
        // Shown once; only the hash is stored.
        key: plaintext,
      },
      201,
    );
  });

  app.get("/v1/apiKeys", async (context) => {
    await requireAdminCaller(context.req.raw);
    deps.store.flushUsage();
    const includeRevoked = context.req.query("include_revoked") === "1";
    const rows = deps.store.list(includeRevoked);
    const usage = deps.store.usage24h();
    const now = Date.now();
    const activeKeys = rows.filter(
      (row) => !row.revokedAt && !(row.expiresAt && Date.parse(row.expiresAt) <= now),
    );
    const expiringKeys = activeKeys.filter((row) => {
      if (!row.expiresAt) return false;
      const diff = Date.parse(row.expiresAt) - now;
      return diff > 0 && diff <= 7 * DAY_MS;
    });
    return context.json({
      apiKeys: rows.map((row) => apiKeyResource(row, usage.byKey.get(row.id))),
      stats: {
        totalKeys: rows.length,
        activeKeys: activeKeys.length,
        expiringKeys: expiringKeys.length,
        calls24h: usage.calls,
        errors24h: usage.errors,
        successRate:
          usage.calls > 0 ? Math.round((1 - usage.errors / usage.calls) * 1000) / 10 : null,
        recentSource: usage.recentSource,
        recentSourceAt: usage.recentSourceAt,
      },
    });
  });

  app.patch("/v1/apiKeys/:id", async (context) => {
    const caller = await requireAdminCaller(context.req.raw);
    const id = context.req.param("id");
    const row = deps.store.get(id);
    if (!row) {
      throw new ApiError("NOT_FOUND", `ApiKey "${id}" was not found.`);
    }
    if (row.revokedAt) {
      throw new ApiError("FAILED_PRECONDITION", "Revoked keys cannot be edited.", "KEY_REVOKED");
    }
    const body = await readJsonObject(context.req.raw);
    const patch: Partial<Pick<ApiKeyRecord, "displayName" | "role" | "profileIds" | "expiresAt">> =
      {};
    if (body.displayName !== undefined) {
      patch.displayName = validDisplayName(body.displayName);
    }
    const role = roleFromBody(body);
    if (role) patch.role = role;
    const expiresAt = expiryFromDays(body.expiresInDays, Date.now());
    if (expiresAt !== undefined) {
      patch.expiresAt = expiresAt?.toISOString() ?? null;
    }
    if (body.profileIds !== undefined) {
      patch.profileIds = await validProfileIds(body.profileIds);
    }
    const updated = deps.store.update(id, patch);
    await deps.recordAudit(caller.actor, "api_key_update", {
      keyId: id,
      fields: Object.keys(patch),
    });
    return context.json(apiKeyResource(updated!));
  });

  app.delete("/v1/apiKeys/:id", async (context) => {
    const caller = await requireAdminCaller(context.req.raw);
    const id = context.req.param("id");
    const row = deps.store.get(id);
    if (!row) {
      throw new ApiError("NOT_FOUND", `ApiKey "${id}" was not found.`);
    }
    if (context.req.query("purge") === "1") {
      if (!row.revokedAt) {
        throw new ApiError(
          "FAILED_PRECONDITION",
          "Revoke the key before deleting it permanently.",
          "KEY_NOT_REVOKED",
        );
      }
      deps.store.purge(id);
      await deps.recordAudit(caller.actor, "api_key_purge", { keyId: id });
      return context.json({});
    }
    if (!row.revokedAt) {
      deps.store.revoke(id);
      await deps.recordAudit(caller.actor, "api_key_delete", { keyId: id });
    }
    return context.json({});
  });

  return app;
}
