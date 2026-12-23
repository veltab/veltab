import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ApiError } from "@veltab/gateway";
import { LocalAuth } from "./auth";
import { ApiKeyStore } from "./api-keys";
import { apiKeyRoutes, apiKeyUsageMiddleware } from "./api-key-routes";

const ADMIN_PASSWORD = "admin-password-123";
const BOOTSTRAP_KEY = "bootstrap-static-key";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "veltab-apikey-routes-"));
  const store = new ApiKeyStore(dir);
  const auth = new LocalAuth(dir, ADMIN_PASSWORD, BOOTSTRAP_KEY, store);
  const audits: { actor: string; action: string }[] = [];
  const identify = async (request: Request) => {
    const identity = auth.identify(request.headers);
    if (!identity) throw new ApiError("UNAUTHENTICATED", "unauthenticated");
    return { role: identity.role, actor: identity.username };
  };
  const app = new Hono();
  app.use("*", apiKeyUsageMiddleware(store));
  app.route(
    "/",
    apiKeyRoutes({
      store,
      identify,
      listProfileIds: async () => ["p1", "p2"],
      recordAudit: async (actor, action) => {
        audits.push({ actor, action });
      },
    }),
  );
  // A stand-in protected route: managed-key calls to it are metered.
  app.get("/v1/profiles", (context) => context.json({ profiles: [] }));
  return { app, store, audits, dir };
}

async function call(app: Hono, method: string, path: string, token?: string, body?: unknown) {
  const response = await app.fetch(
    new Request(`http://local${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as Record<string, never>) : {},
    text,
  };
}

describe("/v1/apiKeys routes", () => {
  test("create → list → update → revoke → purge lifecycle", async () => {
    const { app, audits } = fixture();

    // Unauthenticated and non-admin callers are refused.
    expect((await call(app, "GET", "/v1/apiKeys")).status).toBe(401);

    const created = await call(app, "POST", "/v1/apiKeys", BOOTSTRAP_KEY, {
      displayName: "CI key",
      scope: "write",
      expiresInDays: 30,
      profileIds: ["p1"],
    });
    expect(created.status).toBe(201);
    const plaintext = created.body.key as string;
    expect(plaintext.startsWith("vtb_")).toBe(true);
    expect(created.body.scope).toBe("write");
    expect(created.body.role).toBe("operator");
    expect(created.body.profileIds).toEqual(["p1"]);
    expect(created.body.expiresAt).not.toBeNull();
    const id = (created.body.name as string).replace("apiKeys/", "");

    // The list shows metadata only: no plaintext, no hash.
    const list = await call(app, "GET", "/v1/apiKeys", BOOTSTRAP_KEY);
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(plaintext);
    expect(list.text).not.toContain("keyHash");
    const rows = list.body.apiKeys as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["state"]).toBe("active");
    expect((list.body.stats as { totalKeys: number }).totalKeys).toBe(1);

    // The new key authenticates; key management requires admin, so
    // this operator key cannot manage keys.
    expect((await call(app, "GET", "/v1/apiKeys", plaintext)).status).toBe(403);

    // Update scope/expiry/profile scope.
    const updated = await call(app, "PATCH", `/v1/apiKeys/${id}`, BOOTSTRAP_KEY, {
      scope: "read",
      expiresInDays: null,
      profileIds: [],
    });
    expect(updated.status).toBe(200);
    expect(updated.body.scope).toBe("read");
    expect(updated.body.role).toBe("viewer");
    expect(updated.body.expiresAt).toBeNull();

    // Revoke: disappears from the default list, cannot be edited,
    // and stops authenticating (metered route now rejects it at
    // the auth layer — here: peek no longer resolves it).
    expect((await call(app, "DELETE", `/v1/apiKeys/${id}`, BOOTSTRAP_KEY)).status).toBe(200);
    const afterRevoke = await call(app, "GET", "/v1/apiKeys", BOOTSTRAP_KEY);
    expect((afterRevoke.body.apiKeys as unknown[]).length).toBe(0);
    const withRevoked = await call(app, "GET", "/v1/apiKeys?include_revoked=1", BOOTSTRAP_KEY);
    expect((withRevoked.body.apiKeys as Record<string, unknown>[])[0]?.["state"]).toBe("revoked");
    expect(
      (await call(app, "PATCH", `/v1/apiKeys/${id}`, BOOTSTRAP_KEY, { displayName: "x" })).status,
    ).toBe(412);

    // Purge requires the revoked state, then removes the row.
    expect((await call(app, "DELETE", `/v1/apiKeys/${id}?purge=1`, BOOTSTRAP_KEY)).status).toBe(
      200,
    );
    const final = await call(app, "GET", "/v1/apiKeys?include_revoked=1", BOOTSTRAP_KEY);
    expect((final.body.apiKeys as unknown[]).length).toBe(0);

    expect(audits.map((a) => a.action)).toEqual([
      "api_key_create",
      "api_key_update",
      "api_key_delete",
      "api_key_purge",
    ]);
  });

  test("validation: bad scope, bad expiry, unknown browsers", async () => {
    const { app } = fixture();
    expect((await call(app, "POST", "/v1/apiKeys", BOOTSTRAP_KEY, { scope: "root" })).status).toBe(
      400,
    );
    expect(
      (await call(app, "POST", "/v1/apiKeys", BOOTSTRAP_KEY, { expiresInDays: 0 })).status,
    ).toBe(400);
    expect(
      (await call(app, "POST", "/v1/apiKeys", BOOTSTRAP_KEY, { expiresInDays: 1.5 })).status,
    ).toBe(400);
    const unknown = await call(app, "POST", "/v1/apiKeys", BOOTSTRAP_KEY, {
      profileIds: ["nope"],
    });
    expect(unknown.status).toBe(400);
    expect((unknown.body.error as { details: { reason: string }[] }).details[0]?.reason).toBe(
      "PROFILE_NOT_FOUND",
    );
    expect((await call(app, "PATCH", "/v1/apiKeys/key_missing", BOOTSTRAP_KEY, {})).status).toBe(
      404,
    );
  });

  test("managed-key requests are metered into the 24h stats", async () => {
    const { app, store } = fixture();
    const created = await call(app, "POST", "/v1/apiKeys", BOOTSTRAP_KEY, {
      displayName: "metered",
      scope: "manage",
    });
    const plaintext = created.body.key as string;
    // Two calls with the managed key (one is the metered stand-in).
    await call(app, "GET", "/v1/profiles", plaintext);
    await call(app, "GET", "/v1/apiKeys", plaintext);
    const list = await call(app, "GET", "/v1/apiKeys", BOOTSTRAP_KEY);
    const stats = list.body.stats as { calls24h: number; successRate: number | null };
    expect(stats.calls24h).toBe(2);
    expect(stats.successRate).toBe(100);
    const row = (list.body.apiKeys as Record<string, unknown>[])[0];
    expect(row?.["calls24h"]).toBe(2);
    expect(row?.["lastUsedAt"]).not.toBeNull();
    // The bootstrap key itself is not metered.
    expect(store.usage24h().calls).toBe(2);
  });

  test("key file on disk contains hashes only", async () => {
    const { app, dir } = fixture();
    const created = await call(app, "POST", "/v1/apiKeys", BOOTSTRAP_KEY, {
      displayName: "disk",
    });
    const raw = readFileSync(join(dir, "api-keys.json"), "utf8");
    expect(raw).not.toContain(created.body.key as string);
    expect(raw).toContain("keyHash");
  });
});
