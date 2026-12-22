/**
 * The pure stream-proxy rules both editions share: KasmVNC basic
 * auth derivation and the CDP endpoint URL rewriting. The raw byte
 * piping (Node http upgrade, workerd fetch-upgrade) is edition
 * server code; these rules keep the wire behavior identical.
 */

import type { Channel } from "@veltab/host";

/** KasmVNC users the entrypoint configures per profile. */
export const KASM_CONTROL_USER = "veltab";
export const KASM_WATCH_USER = "veltab-view";

/**
 * The read-only Kasm user's password, derived from the profile's
 * control secret. The image entrypoint derives it identically
 * (sha256 hex of "veltab-watch-v1:" + control, first 32 hex).
 */
export async function kasmWatchPassword(control: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`veltab-watch-v1:${control}`).buffer as ArrayBuffer,
  );
  return [...new Uint8Array(digest).subarray(0, 16)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Basic auth header for the KasmVNC control user. */
export function kasmControlAuth(control: string): string {
  return basicAuth(KASM_CONTROL_USER, control);
}

/** Basic auth header for the read-only watch user (server-enforced view-only VNC). */
export function kasmWatchAuth(control: string): Promise<string> {
  return kasmWatchPassword(control).then((password) => basicAuth(KASM_WATCH_USER, password));
}

function basicAuth(user: string, password: string): string {
  return `Basic ${btoa(`${user}:${password}`)}`;
}

// ----------------------------------------------------------------
// CDP endpoint rewriting

/**
 * The external CDP path prefix a gateway serves, e.g. `/cdp/<id>`.
 * The container's `/json` payloads carry absolute
 * webSocketDebuggerUrls pointing at the container; every such URL
 * is rewritten onto the external path with a scoped token, and the
 * upgrade route maps `/ws/<rest>` back onto `/devtools/<rest>`.
 */
export function rewriteCdpTargets(
  payload: unknown,
  options: { cdpBase: string; token: string },
): unknown {
  if (Array.isArray(payload)) {
    return payload.map((entry) => rewriteCdpTarget(entry, options));
  }
  return rewriteCdpTarget(payload, options);
}

function rewriteCdpTarget(
  entry: unknown,
  options: { cdpBase: string; token: string },
): unknown {
  if (typeof entry !== "object" || entry === null) return entry;
  const target = { ...(entry as Record<string, unknown>) };
  const wsUrl = target["webSocketDebuggerUrl"];
  if (typeof wsUrl === "string" && wsUrl !== "") {
    const pageId = wsUrl.split("/devtools/page/")[1]?.split("?")[0];
    if (pageId) {
      target["webSocketDebuggerUrl"] = `${options.cdpBase}/ws/${pageId}?token=${options.token}`;
    } else {
      delete target["webSocketDebuggerUrl"];
    }
  }
  return target;
}

/** Map an external CDP upgrade path onto the container's path. */
export function cdpContainerPath(externalPath: string): string {
  const rest = externalPath.replace(/^\/ws\//, "");
  return `/devtools/${rest}`;
}

/** True when the request is a WebSocket upgrade for the CDP relay. */
export function isWebSocketUpgrade(request: Request): boolean {
  const connection = request.headers.get("connection") ?? "";
  const upgrade = request.headers.get("upgrade") ?? "";
  return /upgrade/i.test(connection) && /websocket/i.test(upgrade);
}

/**
 * Open the container side of a proxied WebSocket: issue the HTTP
 * upgrade through the runtime channel and return the raw socket.
 * Edition servers pipe this against their inbound upgrade socket.
 */
export async function openUpstreamUpgrade(
  channel: Channel,
  containerPath: string,
  headers: Record<string, string>,
): Promise<import("@veltab/host").SocketChannel> {
  const socket = await channel.socket();
  const head = [
    `GET ${containerPath} HTTP/1.1`,
    ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
    "Connection: Upgrade",
    "Upgrade: websocket",
    "\r\n",
  ]
    .join("\r\n")
    .replace(/\r\n\r\n$/, "\r\n\r\n");
  const writer = socket.writable.getWriter();
  await writer.write(new TextEncoder().encode(head));
  writer.releaseLock();
  return socket;
}
