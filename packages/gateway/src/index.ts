/**
 * The Veltab API gateway: the /v1 profile routes, MCP endpoint, and
 * the pure stream-proxy rules, composed once and mounted by both
 * editions. The cloud app adds platform routes (auth, billing,
 * admin) alongside; the open-source server mounts this alone
 * behind local auth.
 */

import { Hono } from "hono";
import type { ProfileResource } from "@veltab/contract";
import type { BrowserService, ProfileRecord, ProfileStatus } from "@veltab/browser";
import { errorBodyOf } from "./errors";
export { ApiError, errorBodyOf } from "./errors";
import { profileRoutes, type ProfileRouteDeps } from "./routes";
import { proxyRoutes } from "./proxies";
export { mcpRoutes, type McpDeps } from "./mcp";
export {
  proxyRoutes,
  resolveLibraryProxyUri,
  type ProxyGeoResult,
  type ProxyLibraryDeps,
  type ProxyRecord,
  type ProxyRouteDeps,
  type ProxyStore,
} from "./proxies";
export {
  cdpContainerPath,
  isWebSocketUpgrade,
  kasmControlAuth,
  kasmWatchAuth,
  kasmWatchPassword,
  openUpstreamUpgrade,
  rewriteCdpTargets,
  KASM_CONTROL_USER,
  KASM_WATCH_USER,
} from "./proxy-rules";

export interface GatewayIdentity {
  /** "viewer" | "operator" | "admin" | api-key principal. */
  role: string;
  /** Display identity for audit rows and lease holders. */
  actor: string;
  /** True when the caller may mutate (operator and above). */
  canOperate: boolean;
}

export interface BrowserGatewayInput extends ProfileRouteDeps {
  service: BrowserService;
  identify(request: Request): Promise<GatewayIdentity>;
  toResource(record: ProfileRecord, status?: ProfileStatus): ProfileResource;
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

  app.route("/", profileRoutes(input));
  if (input.proxies) {
    app.route(
      "/",
      proxyRoutes({
        service: input.service,
        identify: input.identify,
        proxies: input.proxies,
      }),
    );
  }

  return app;
}

export { profileRoutes };
export type { ProfileRouteDeps };
