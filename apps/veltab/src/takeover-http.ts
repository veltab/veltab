/**
 * The HTTP half of the takeover path in the local server: the
 * KasmVNC web client the console's RemotePlayer iframe loads.
 * routeUpgrade (main.ts) pipes only the WebSocket upgrade; the
 * client's document and assets are plain HTTP under the same
 * /takeover/<profileId>/<mode>/<token>/ prefix and are served by
 * KasmVNC's own web root inside the profile container (the image
 * bakes the vendored client into it), so this proxy forwards
 * them through the runtime channel with the mode's KasmVNC basic
 * auth injected — the same split the cloud's profile stream
 * proxy makes. Without it, takeover GETs fall through to the
 * console SPA fallback and the player times out staring at the
 * console's own index.html.
 *
 * Kept beside main.ts (which boots the server on import) so the
 * auth rule and header hygiene are unit-testable.
 */

import { kasmControlAuth, kasmWatchAuth } from "@veltab/gateway";
import type { Channel } from "@veltab/host";

export interface TakeoverHttpDeps {
  /** Verify a signed takeover token for the given mode. */
  verifyToken(token: string, mode: string): { profileId: string } | null;
  /** Local session / API-key identity for the request, if any. */
  identify(headers: Headers): { username: string } | null;
  /** The profile's KasmVNC secret holder, or null when unknown. */
  getProfile(profileId: string): Promise<{ kasmPassword: string } | null>;
  /** Open a channel to the profile container's KasmVNC service. */
  connect(ref: string): Promise<Channel>;
}

const TAKEOVER_PATH = /^\/takeover\/([^/]+)\/(watch|control)\/([^/]+)(\/.*)?$/;

/**
 * Answer one HTTP request under the takeover path, or return
 * null when the path is not a takeover path at all. The auth
 * rule mirrors routeUpgrade: a signed token valid for this
 * profile and mode, or any local session/API-key identity.
 */
export async function proxyTakeoverHttp(
  deps: TakeoverHttpDeps,
  request: Request,
): Promise<Response | null> {
  const url = new URL(request.url);
  const match = TAKEOVER_PATH.exec(url.pathname);
  if (!match) return null;
  const profileId = match[1]!;
  const mode = match[2]!;
  const token = match[3]!;
  const rest = match[4] ?? "/";

  const valid = deps.verifyToken(token, mode);
  const session = deps.identify(request.headers);
  if ((!valid || valid.profileId !== profileId) && !session) {
    return takeoverError(401, "unauthenticated", "UNAUTHENTICATED");
  }
  const record = await deps.getProfile(profileId);
  if (!record) {
    return takeoverError(404, "profile not found", "NOT_FOUND");
  }

  // Watch mode enforces the read-only Kasm user server-side; the
  // derivations match the WebSocket half in routeUpgrade.
  const authorization =
    mode === "watch"
      ? await kasmWatchAuth(record.kasmPassword)
      : kasmControlAuth(record.kasmPassword);

  let channel: Channel;
  try {
    channel = await deps.connect(`fp-${profileId}`);
  } catch {
    return takeoverError(502, "profile screen unavailable", "UNAVAILABLE");
  }
  // The channel resolves the request by path + query against the
  // container service; the origin here is a placeholder.
  const upstream = new Request(`http://kasmvnc${rest}${url.search}`, {
    method: request.method,
    headers: takeoverUpstreamHeaders(request.headers, authorization),
    body:
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : request.body,
    // A streamed request body needs the duplex marker (same cast
    // the DockerRuntime channel fetch applies).
    ...(request.body ? { duplex: "half" } : {}),
  } as RequestInit);
  try {
    return await channel.fetch(upstream);
  } catch {
    return takeoverError(502, "profile screen unavailable", "UNAVAILABLE");
  }
}

/**
 * Headers for the upstream side of the takeover HTTP proxy. The
 * client's own headers pass through except the ones that must
 * not cross into the profile container: Host (the channel sets
 * its own), the console's session Cookie, Referer (it carries
 * the console URL, and for in-frame requests the token-bearing
 * takeover URL — the same deletion the cloud stream proxy makes
 * for KasmVNC), and Authorization, which is replaced by the
 * KasmVNC basic auth derived server-side.
 */
export function takeoverUpstreamHeaders(
  incoming: Headers,
  authorization: string,
): Headers {
  const headers = new Headers(incoming);
  headers.delete("host");
  headers.delete("cookie");
  headers.delete("referer");
  headers.set("authorization", authorization);
  return headers;
}

/** Plain JSON wire error — never the SPA page. */
function takeoverError(
  code: 401 | 404 | 502,
  message: string,
  status: string,
): Response {
  return new Response(JSON.stringify({ error: { code, message, status } }), {
    status: code,
    headers: { "content-type": "application/json" },
  });
}
