/**
 * Proxy URI shape check (@veltab/console). Pure module — no React
 * or UI imports — so tests and non-UI consumers can use it without
 * pulling the component tree.
 */

const PROXY_SCHEMES = ["http:", "https:", "socks5:", "socks5h:"];

/** Client-side shape check for a proxy URI; the server re-validates. */
export function isValidProxy(value: string): boolean {
  try {
    const url = new URL(value);
    return PROXY_SCHEMES.includes(url.protocol) && url.hostname !== "";
  } catch {
    return false;
  }
}
