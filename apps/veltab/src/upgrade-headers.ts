/**
 * Header construction for the upstream side of a WebSocket upgrade
 * the local server proxies into a profile container (see
 * pipeUpgrade in main.ts). Kept pure so the per-service rules are
 * unit-testable without booting the server.
 */

/** Services the local upgrade proxy can address in a container. */
export type UpgradeService = "kasmvnc" | "cdp" | "camera" | "bridgeWs";

const WEBSOCKET_HEADERS = [
  "sec-websocket-key",
  "sec-websocket-protocol",
  "sec-websocket-version",
  "sec-websocket-extensions",
] as const;

/**
 * Build the upstream upgrade headers from the caller's handshake.
 * Only the WebSocket negotiation headers cross the proxy, plus the
 * Host and whatever the caller injected (extraHeaders, e.g. the
 * KasmVNC authorization the takeover route derives server-side).
 *
 * The WS Origin rule is per-service — the same rule the NodeLink
 * data plane applies (nodelink/data-plane.ts): KasmVNC refuses
 * upgrades without an Origin header, while CDP rejects handshakes
 * carrying one. So the caller's Origin is forwarded to KasmVNC
 * only, synthesizing a loopback Origin when the caller sent none
 * (relays may strip it); other services never receive an Origin.
 * Do not "simplify" this into forwarding Origin for every service.
 */
export function upstreamUpgradeHeaders(
  service: UpgradeService,
  requestHeaders: Record<string, string | string[] | undefined>,
  extraHeaders: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...extraHeaders };
  for (const key of WEBSOCKET_HEADERS) {
    const value = requestHeaders[key];
    if (typeof value === "string") headers[key] = value;
  }
  headers.host =
    typeof requestHeaders.host === "string"
      ? requestHeaders.host
      : "localhost";
  if (service === "kasmvnc") {
    const callerOrigin = requestHeaders.origin;
    headers.origin =
      typeof callerOrigin === "string" && callerOrigin !== ""
        ? callerOrigin
        : "http://127.0.0.1:6901";
  }
  return headers;
}
