/**
 * The Veltab API gateway: the /v1 profile routes, MCP endpoint, and
 * stream proxies, composed once and mounted by both editions. The
 * cloud app adds platform routes (auth, billing, admin) alongside;
 * the open-source server mounts this alone behind local auth.
 */

import { Hono } from "hono";
import { DEFAULTS, type ProfileResource } from "@veltab/contract";
import type { BrowserService } from "@veltab/browser";
import { ApiError, errorBodyOf } from "./errors";

/** How the gateway authenticates a caller (edition-specific). */
export interface GatewayIdentity {
  /** "viewer" | "operator" | "admin" | api-key principal. */
  role: string;
  /** Display identity for audit rows. */
  actor: string;
  /** True when the caller may mutate (operator and above). */
  canOperate: boolean;
}

export interface BrowserGatewayInput {
  service: BrowserService;
  /** Resolve the caller for a request; throw ApiError(UNAUTHENTICATED). */
  identify(request: Request): Promise<GatewayIdentity>;
  /** Map a domain record to the wire resource. */
  toResource(record: Awaited<ReturnType<BrowserService["list"]>>[number]): ProfileResource;
}

/**
 * Compose the shared gateway app. Editions mount the result at
 * their origin root; every route is /v1/* on both.
 */
export function createBrowserGateway(input: BrowserGatewayInput): Hono {
  const app = new Hono();

  app.onError((error, context) => {
    const body = errorBodyOf(error);
    return context.json({ error: body }, body.code as 500);
  });

  app.get("/v1/health", (context) => context.json({ ok: true }));

  app.get("/v1/profiles", async (context) => {
    const identity = await input.identify(context.req.raw);
    if (!identity.actor) {
      throw new ApiError("UNAUTHENTICATED", "unauthenticated");
    }
    const records = await input.service.list();
    return context.json({
      profiles: records.map((record) => input.toResource(record)),
    });
  });

  app.get("/v1/profiles/:id", async (context) => {
    await input.identify(context.req.raw);
    const record = await input.service.get(context.req.param("id"));
    if (!record) {
      throw new ApiError("NOT_FOUND", "profile not found");
    }
    return context.json({ profile: input.toResource(record) });
  });

  return app;
}

/** Re-exported so hosts build default-bearing payloads uniformly. */
export { DEFAULTS };
