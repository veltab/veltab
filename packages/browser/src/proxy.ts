/**
 * The proxy protocol registry and URI hygiene. New protocols land
 * here plus the image's forwarder config and the console scheme
 * list — three touches, nothing else.
 */

import { ValidationError, isMaskedProxy } from "./model";

/** One proxy protocol. */
export interface ProxyProtocol {
  /** URI scheme (lowercase). */
  scheme: string;
  /** How the in-image forwarder reaches upstream with this scheme. */
  upstream: "http-connect" | "socks4" | "socks5";
  /** Carries inline user:pass credentials. */
  credentials: boolean;
}

/** The supported proxy protocols, registry order = UI order. */
export const PROXY_PROTOCOLS: ProxyProtocol[] = [
  { scheme: "http", upstream: "http-connect", credentials: true },
  { scheme: "https", upstream: "http-connect", credentials: true },
  { scheme: "socks4", upstream: "socks4", credentials: false },
  { scheme: "socks5", upstream: "socks5", credentials: true },
  { scheme: "socks5h", upstream: "socks5", credentials: true },
];

const SCHEMES = new Set(PROXY_PROTOCOLS.map((protocol) => protocol.scheme));

export function proxyProtocolFor(scheme: string): ProxyProtocol | undefined {
  return PROXY_PROTOCOLS.find((protocol) => protocol.scheme === scheme.toLowerCase());
}

/** A structurally valid, unmasked proxy URI: scheme, host, optional port. */
export function parseProxyUri(
  value: string,
): { protocol: ProxyProtocol; uri: URL } {
  const trimmed = value.trim();
  let uri: URL;
  try {
    uri = new URL(trimmed);
  } catch {
    throw new ValidationError(`invalid proxy url: ${trimmed.slice(0, 64)}`);
  }
  const protocol = proxyProtocolFor(uri.protocol.slice(0, -1));
  if (!protocol) {
    throw new ValidationError(
      `unsupported proxy scheme ${JSON.stringify(uri.protocol.slice(0, -1))}`,
    );
  }
  if (!uri.hostname) throw new ValidationError("proxy host is required");
  if (isMaskedProxy(trimmed)) {
    throw new ValidationError("proxy is masked; enter the full proxy URI");
  }
  return { protocol, uri };
}

/** Mask credentials for display: scheme://***@host[:port]. */
export function maskProxyUri(value: string): string {
  if (!value) return value;
  const at = value.lastIndexOf("@");
  const schemeEnd = value.indexOf("://");
  if (schemeEnd > 0 && at > schemeEnd + 1) {
    return `${value.slice(0, schemeEnd + 3)}***@${value.slice(at + 1)}`;
  }
  return value;
}

/** host:port only (never credentials). */
export function proxyHostOf(value: string): string | null {
  try {
    const uri = new URL(value.trim());
    return uri.host || null;
  } catch {
    return null;
  }
}

/**
 * Hosts a proxy may never target unless the operator explicitly
 * allows private targets (self-hosted deployments may; the cloud
 * never does). Structural only — DNS resolution happens in the
 * GeoProbe port at runtime.
 */
export function isPrivateProxyHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  return isPrivateIpLiteral(lower);
}

function isPrivateIpLiteral(host: string): boolean {
  // IPv4 literal
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const bytes = v4.slice(1).map(Number);
    if (bytes.some((b) => b > 255)) return false;
    const [a, b] = bytes as [number, number, number, number];
    if (a === 10 || a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true; // link-local
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 0) return true; // unspecified / this-network
    if (a >= 224) return true; // multicast + reserved
    // TEST-NET / benchmark ranges
    if (a === 192 && b === 0 && bytes[2] === 2) return true; // TEST-NET-1
    if (a === 198 && b === 51 && bytes[2] === 100) return true; // TEST-NET-2
    if (a === 198 && b === 18 && bytes[2]! <= 19) return true; // 198.18.0.0/15
    if (a === 203 && b === 0 && bytes[2] === 113) return true; // TEST-NET-3
    return false;
  }
  // IPv6 literal (strip brackets)
  const v6 = host.replace(/^\[|\]$/g, "");
  if (v6.includes(":")) {
    const lower6 = v6.toLowerCase();
    if (lower6 === "::" || lower6 === "::1") return true;
    if (lower6.startsWith("fe80") || lower6.startsWith("fc") || lower6.startsWith("fd")) return true;
    if (lower6.startsWith("ff")) return true; // multicast
    if (lower6.startsWith("64:ff9b")) return true; // NAT64
    if (lower6.startsWith("2001:db8")) return true; // documentation
    if (/^::ffff:(\d{1,3}\.){3}\d{1,3}$/.test(lower6)) {
      return isPrivateIpLiteral(lower6.slice(7));
    }
    return false;
  }
  return false;
}
