/**
 * Proxy URI shape check and split/compose helpers (@veltab/console).
 * Pure module — no React or UI imports — so tests and non-UI
 * consumers can use it without pulling the component tree.
 */

const PROXY_SCHEMES = ["http:", "https:", "socks4:", "socks5:", "socks5h:"];

export type ProxyScheme = "http" | "https" | "socks4" | "socks5";

export interface ParsedProxyUri {
  scheme: ProxyScheme;
  /** Everything after `scheme://` (host:port or user:pass@host:port). */
  address: string;
}

/** Client-side shape check for a proxy URI; the server re-validates. */
export function isValidProxy(value: string): boolean {
  try {
    const url = new URL(value);
    return PROXY_SCHEMES.includes(url.protocol) && url.hostname !== "";
  } catch {
    return false;
  }
}

/**
 * Split a proxy URI into the protocol picker value and the address
 * text. Returns null for empty or unsupported input so callers can
 * fall back to an empty/default form. `socks5h://` maps to the
 * `socks5` option (the UI only offers http/https/socks5).
 */
export function parseProxyUri(value: string): ParsedProxyUri | null {
  const trimmed = value.trim();
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.+)$/.exec(trimmed);
  if (!match) return null;
  const rawScheme = `${match[1]!.toLowerCase()}:`;
  if (!PROXY_SCHEMES.includes(rawScheme)) return null;
  const address = match[2]!.trim();
  if (!address) return null;
  const scheme: ProxyScheme =
    rawScheme === "https:"
      ? "https"
      : rawScheme === "http:"
        ? "http"
        : rawScheme === "socks4:"
          ? "socks4"
          : "socks5";
  return { scheme, address };
}

/** Reassemble the URI submitted to the adapter from the split fields. */
export function composeProxyUri(
  scheme: ProxyScheme | string,
  address: string,
): string {
  return `${scheme}://${address.trim()}`;
}
