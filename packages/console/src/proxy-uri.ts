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
export function composeProxyUri(scheme: ProxyScheme | string, address: string): string {
  return `${scheme}://${address.trim()}`;
}

export interface ProxyUriParts {
  /** Protocol picker value; `socks5h://` keeps its own value. */
  protocol: "http" | "https" | "socks4" | "socks5" | "socks5h";
  host: string;
  /** Explicit port from the URI, or null when the URI carries none. */
  port: number | null;
  username: string;
  password: string;
}

/** Conventional port per protocol, used when a pasted URI omits one. */
export function defaultProxyPort(protocol: ProxyUriParts["protocol"]): number {
  return protocol === "http" || protocol === "https" ? 8080 : 1080;
}

/**
 * Fully split a pasted proxy URI (`socks5://user:pass@host:port`)
 * into the proxy form's fields. Returns null when the text is not a
 * complete URI with a supported scheme and a host, so the caller can
 * flag it inline instead of guessing. Credentials are percent-decoded.
 */
export function parseProxyUriParts(value: string): ProxyUriParts | null {
  const trimmed = value.trim();
  if (!trimmed.includes("://")) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!PROXY_SCHEMES.includes(url.protocol) || url.hostname === "") return null;
  const protocol = url.protocol.slice(0, -1) as ProxyUriParts["protocol"];
  let username = "";
  let password = "";
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    return null;
  }
  return {
    protocol,
    // URL keeps the brackets on IPv6 literals; the form (and the
    // server) work with the bare address.
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port ? Number(url.port) : null,
    username,
    password,
  };
}
