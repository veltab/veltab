/**
 * Takeover page-URL construction for the local server.
 *
 * The vendored KasmVNC client builds its WebSocket URL as
 * ws(s)://<host>:<port>/<path>, where `path` is a client
 * setting read from the page URL's own query string
 * (WebUtil.getConfigVar('path', 'websockify')). Nothing in
 * the takeover route itself tells the client where the socket
 * lives, so the page URL must carry `?path=` pointing back at
 * this session's websockify route — the same construction the
 * cloud's takeoverUrl response uses. Without it the client
 * falls back to the default `websockify` at the server root,
 * where no upgrade route exists, and the connection closes
 * before the handshake (the client reports "Failed when
 * connecting: Connection closed (code: 1006)").
 *
 * Kept beside main.ts (which boots the server on import) so
 * the construction is unit-testable.
 */

/**
 * The client-side `path` value for one takeover session: the
 * session's websockify route without its leading slash (the
 * client prepends '/' itself when it builds the socket URL).
 */
export function kasmSocketPath(
  profileId: string,
  mode: string,
  token: string,
): string {
  return `takeover/${profileId}/${mode}/${token}/websockify`;
}

/**
 * The page URL for one takeover session: loaded by the
 * console's RemotePlayer iframe, or by a browser when an MCP
 * client opens the takeover URL directly.
 */
export function takeoverPageUrl(
  profileId: string,
  mode: string,
  token: string,
): string {
  const path = encodeURIComponent(kasmSocketPath(profileId, mode, token));
  return `/takeover/${profileId}/${mode}/${token}/?path=${path}`;
}
