/**
 * Exit-IP geo probe: HEAD a geo endpoint through the proxy and
 * parse country/city/timezone/lang. Ported from the Go agent
 * (internal/geo): plain HTTP via CONNECT, SOCKS5 by hand, private
 * targets refused unless the operator allows them.
 */

import { connect as netConnect, type Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { GeoProbe, GeoResult } from "@veltab/browser";
import { isPrivateProxyHost, PROXY_PROTOCOLS } from "@veltab/browser";

interface ParsedProxy {
  protocol: string;
  host: string;
  port: number;
  authorization?: string;
  userId?: string;
}

function parseProxy(proxyUri: string | null): ParsedProxy | null {
  if (!proxyUri) return null;
  const url = new URL(proxyUri);
  const authorization =
    url.username || url.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString("base64")}`
      : undefined;
  const protocol = url.protocol.replace(":", "").toLowerCase();
  return {
    protocol,
    host: url.hostname,
    port:
      Number(url.port) ||
      (url.protocol.startsWith("https")
        ? 443
        : protocol.startsWith("socks")
          ? 1080
          : 8080),
    // SOCKS4 carries a user id, not a Basic credential.
    authorization: protocol === "socks4" ? undefined : authorization,
    userId: protocol === "socks4" ? decodeURIComponent(url.username) : undefined,
  };
}

export class LocalGeoProbe implements GeoProbe {
  constructor(
    private readonly endpoint: string,
    private readonly timeoutMs = 8000,
  ) {}

  async assertProxyAllowed(proxyUri: string, allowPrivate: boolean): Promise<void> {
    const parsed = parseProxy(proxyUri)!;
    if (isPrivateProxyHost(parsed.host)) {
      if (!allowPrivate) {
        throw new Error(`private proxy host ${parsed.host} is not allowed`);
      }
      return;
    }
    if (isIP(parsed.host)) return;
    const addresses = await lookup(parsed.host, { all: true }).catch(() => []);
    if (!allowPrivate && addresses.some((address) => isPrivateProxyHost(address.address))) {
      throw new Error(`proxy host ${parsed.host} resolves to a private address`);
    }
    if (!PROXY_PROTOCOLS.some((protocol) => protocol.scheme === parsed.protocol)) {
      throw new Error(`unsupported proxy scheme ${parsed.protocol}`);
    }
  }

  async detect(input: { proxyUri: string | null; force?: boolean }): Promise<GeoResult> {
    const body = await this.fetchThrough(input.proxyUri, this.endpoint, "HEAD");
    return parseGeo(body);
  }

  /** HEAD/GET a URL through an optional proxy; returns the body. */
  private async fetchThrough(
    proxyUri: string | null,
    url: string,
    method: "HEAD" | "GET",
  ): Promise<string> {
    const proxy = parseProxy(proxyUri);
    if (!proxy) {
      const response = await fetch(url, { method, signal: AbortSignal.timeout(this.timeoutMs) });
      return await response.text();
    }
    const target = new URL(url);
    const socket = await this.openTunnel(proxy, target.hostname, Number(target.port) || 443);
    try {
      const path = `${target.pathname}${target.search}`;
      const request =
        `${method} ${path} HTTP/1.1\r\n` +
        `Host: ${target.hostname}\r\n` +
        "Connection: close\r\n\r\n";
      socket.write(request);
      return await readUntilClose(socket);
    } finally {
      socket.destroy();
    }
  }

  /** CONNECT (HTTP proxies) or hand-rolled SOCKS5 connect. */
  private async openTunnel(
    proxy: ParsedProxy,
    host: string,
    port: number,
  ): Promise<Socket> {
    const socket = netConnect(proxy.port, proxy.host);
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socket.once("connect", resolvePromise);
      socket.once("error", rejectPromise);
    });
    socket.setTimeout(this.timeoutMs);
    if (proxy.protocol === "socks4") {
      await socks4Handshake(socket, proxy, host, port);
      return socket;
    }
    if (proxy.protocol.startsWith("socks5")) {
      await socks5Handshake(socket, proxy, host, port);
      return socket;
    }
    // HTTP CONNECT.
    const connectLine =
      proxy.authorization
        ? `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Authorization: ${proxy.authorization}\r\n\r\n`
        : `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`;
    socket.write(connectLine);
    const response = await readHeader(socket);
    if (!response.includes(" 200")) {
      throw new Error(`proxy connect failed: ${response.split("\r\n")[0]}`);
    }
    return socket;
  }
}

async function socks5Handshake(
  socket: Socket,
  proxy: ParsedProxy,
  host: string,
  port: number,
): Promise<void> {
  const hasAuth = Boolean(proxy.authorization);
  socket.write(Buffer.from(hasAuth ? [5, 1, 2] : [5, 1, 0]));
  let reply = await readExact(socket, 2);
  if (reply[1] === 2 && hasAuth) {
    const decoded = Buffer.from(
      (proxy.authorization ?? "").replace(/^Basic /, ""),
      "base64",
    );
    const user = decoded.subarray(0, decoded.indexOf(0x3a));
    const pass = decoded.subarray(decoded.indexOf(0x3a) + 1);
    socket.write(
      Buffer.concat([
        Buffer.from([1, user.length]),
        user,
        Buffer.from([pass.length]),
        pass,
      ]),
    );
    reply = await readExact(socket, 2);
    if (reply[1] !== 0) throw new Error("socks5 auth failed");
  } else if (reply[1] !== 0) {
    throw new Error("socks5: no acceptable auth method");
  }
  const domain = Buffer.from(host, "utf8");
  socket.write(
    Buffer.concat([
      Buffer.from([5, 1, 0, 3, domain.length]),
      domain,
      Buffer.from([(port >> 8) & 0xff, port & 0xff]),
    ]),
  );
  reply = await readExact(socket, 4);
  if (reply[3] === 1) await readExact(socket, 6);
  else if (reply[3] === 3) {
    const length = (await readExact(socket, 1))[0]!;
    await readExact(socket, length + 2);
  } else if (reply[3] === 4) await readExact(socket, 18);
  else throw new Error(`socks5: unexpected address type ${reply[3]}`);
}

/** SOCKS4a CONNECT: DSTIP 0.0.0.1 asks the proxy to resolve the hostname. */
async function socks4Handshake(
  socket: Socket,
  proxy: ParsedProxy,
  host: string,
  port: number,
): Promise<void> {
  const userId = Buffer.from(proxy.userId ?? "", "utf8");
  const hostBytes = Buffer.from(host, "utf8");
  socket.write(
    Buffer.concat([
      Buffer.from([4, 1, (port >> 8) & 0xff, port & 0xff, 0, 0, 0, 1]),
      userId,
      Buffer.from([0]),
      hostBytes,
      Buffer.from([0]),
    ]),
  );
  const reply = await readExact(socket, 8);
  if (reply[0] !== 0 || reply[1] !== 0x5a) {
    throw new Error("socks4 connect failed");
  }
}

async function readHeader(socket: Socket): Promise<string> {
  let text = "";
  while (!text.includes("\r\n\r\n")) {
    const [chunk] = await readChunk(socket);
    if (!chunk) throw new Error("proxy closed during handshake");
    text += chunk.toString("latin1");
    if (text.length > 16 * 1024) throw new Error("proxy handshake too large");
  }
  return text;
}

async function readUntilClose(socket: Socket): Promise<string> {
  const chunks: Buffer[] = [];
  for (;;) {
    const [chunk, done] = await readChunk(socket);
    if (chunk) chunks.push(chunk);
    if (done) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}

function readChunk(socket: Socket): Promise<[Buffer | null, boolean]> {
  return new Promise((resolvePromise) => {
    const onData = (chunk: Buffer) => {
      cleanup();
      resolvePromise([chunk, false]);
    };
    const onEnd = () => {
      cleanup();
      resolvePromise([null, true]);
    };
    const onError = () => {
      cleanup();
      resolvePromise([null, true]);
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("error", onError);
  });
}

async function readExact(socket: Socket, length: number): Promise<Buffer> {
  let buffer = Buffer.alloc(0);
  while (buffer.length < length) {
    const [chunk] = await readChunk(socket);
    if (!chunk) throw new Error("connection closed mid-handshake");
    buffer = Buffer.concat([buffer, chunk]);
  }
  return buffer.subarray(0, length);
}

/** Parse the geo endpoint's JSON body into a GeoResult. */
export function parseGeo(body: string): GeoResult {
  try {
    const data = JSON.parse(body) as Record<string, unknown>;
    const pick = (keys: string[]): string | undefined => {
      for (const key of keys) {
        const value = data[key];
        if (typeof value === "string" && value) return value;
      }
      return undefined;
    };
    return {
      ip: pick(["ip", "query", "ipAddress"]),
      country: pick(["country", "country_name", "countryCode"]),
      city: pick(["city"]),
      timezone: pick(["timezone", "time_zone"]),
      language: pick(["lang", "language", "locale"]),
    };
  } catch {
    return {};
  }
}
