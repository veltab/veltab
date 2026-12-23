/**
 * The /v1 secure store routes: thin Hono wrappers over the
 * shared VaultService. All rules (validation, ask gate, audit)
 * live in the service so the MCP tools enforce the same path.
 * Mounted by createBrowserGateway when the edition supplies a
 * vault service.
 */

import { Hono } from "hono";
import { ApiError } from "./errors";
import type { GatewayIdentity } from "./index";
import type { VaultCaller, VaultService } from "./vault";

export interface VaultRouteDeps {
  vault: VaultService;
  identify(request: Request): Promise<GatewayIdentity>;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as unknown;
    return (body ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function callerOf(identity: GatewayIdentity): VaultCaller {
  return {
    actor: identity.actor,
    canOperate: identity.canOperate,
    viaApiKey: identity.viaApiKey ?? false,
  };
}

export function vaultRoutes(deps: VaultRouteDeps): Hono {
  const app = new Hono();

  app.post("/v1/vaultEntries", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const body = await readJson(context.req.raw);
    const created = await deps.vault.create(callerOf(identity), body);
    return context.json(created, 201);
  });

  app.get("/v1/vaultEntries", async (context) => {
    await deps.identify(context.req.raw);
    const url = new URL(context.req.raw.url);
    const body = await deps.vault.list({
      q: url.searchParams.get("q") ?? undefined,
      profileId: url.searchParams.get("profile_id") ?? undefined,
      category: url.searchParams.get("category") ?? undefined,
    });
    return context.json(body);
  });

  app.get("/v1/vaultEntries/:id", async (context) => {
    await deps.identify(context.req.raw);
    return context.json(await deps.vault.get(context.req.param("id")));
  });

  app.patch("/v1/vaultEntries/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    const body = await readJson(context.req.raw);
    const updated = await deps.vault.update(callerOf(identity), context.req.param("id"), body);
    return context.json(updated);
  });

  app.delete("/v1/vaultEntries/:id", async (context) => {
    const identity = await deps.identify(context.req.raw);
    await deps.vault.remove(callerOf(identity), context.req.param("id"));
    return context.json({});
  });

  // Custom methods :reveal / :totp (AIP-136), same :action split
  // pattern as the profile verbs.
  app.post("/v1/vaultEntries/:action", async (context) => {
    const [entryId, verb] = context.req.param("action").split(":");
    if (!entryId || (verb !== "reveal" && verb !== "totp")) {
      throw new ApiError(
        "NOT_FOUND",
        "secure store entry action not found",
        "VAULT_ENTRY_NOT_FOUND",
      );
    }
    const identity = await deps.identify(context.req.raw);
    const caller = callerOf(identity);
    const result =
      verb === "totp"
        ? await deps.vault.totp(caller, entryId)
        : await deps.vault.reveal(caller, entryId);
    return context.json(result);
  });

  return app;
}
