/**
 * WP3 cloud data plane: the HTTP + WebSocket proxy served by a cloud
 * node on its loopback agent port. Requests arrive through the
 * NodeLink WSS data relay and carry a short-lived Ed25519 stream token
 * signed by the cloud platform. The verifier reads the current
 * platform public key from disk on every call so a rotated key takes
 * effect without restarting the agent.
 */

import {
  createPublicKey,
  verify as verifySignature,
  type KeyObject,
} from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import { PORTS, type ServiceName } from "@veltab/contract";
import type { ProfileRecord } from "@veltab/browser";
import {
  cdpContainerPath,
  kasmControlAuth,
  kasmWatchAuth,
  openUpstreamUpgrade,
} from "@veltab/gateway";
import type { Channel, SocketChannel } from "@veltab/host";
import type { Context } from "hono";
import { dataPlaneDebug, headerDigest } from "./debug-log";

export const STREAM_TOKEN_HEADER = "x-veltab-stream-token";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export type StreamScope = "watch" | "control" | "cdp" | "camera" | "bridge" | "sidecar";

interface PortConfig {
  service: ServiceName;
  scopes: readonly StreamScope[];
}

const PORT_CONFIG = new Map<number, PortConfig>([
  [PORTS.kasmvnc, { service: "kasmvnc", scopes: ["watch", "control"] }],
  [PORTS.cdp, { service: "cdp", scopes: ["cdp"] }],
  [PORTS.camera, { service: "camera", scopes: ["camera"] }],
  [PORTS.sidecar, { service: "sidecar", scopes: ["sidecar"] }],
  [PORTS.bridgeHttp, { service: "bridgeHttp", scopes: ["bridge"] }],
  [PORTS.bridgeWs, { service: "bridgeWs", scopes: ["bridge"] }],
]);

export interface StreamTokenPublicKey {
  /** Raw 32-byte Ed25519 public key, base64url encoded. */
  keyB64url: string;
  keyId?: string;
}

export interface StreamTokenVerifierOptions {
  /**
   * Trusted platform keys (current first, rotation predecessor
   * second); called for every verification. During a key rotation
   * both keys verify, so tokens minted just before the cloud
   * switched signing keys stay valid until they expire.
   */
  publicKeys: () => StreamTokenPublicKey[];
  /** Clock in milliseconds (Date.now); injectable for tests. */
  now?: () => number;
}

export interface StreamTokenVerifier {
  verify(token: string, profileId: string, port: number): { scope: StreamScope } | null;
}

interface StreamTokenPayload {
  profileId: string;
  scope: string;
  exp: number;
  keyId?: string;
}

export function createStreamTokenVerifier(
  options: StreamTokenVerifierOptions,
): StreamTokenVerifier {
  const now = options.now ?? (() => Date.now());
  return {
    verify(token, profileId, port) {
      const config = PORT_CONFIG.get(port);
      if (!config) return null;

      const parts = token.split(".");
      if (parts.length !== 3 || parts[0] !== "v1") return null;
      const payloadSegment = parts[1];
      const signatureSegment = parts[2];
      if (!payloadSegment || !signatureSegment) return null;

      let payload: StreamTokenPayload;
      try {
        const decoded = JSON.parse(
          Buffer.from(payloadSegment, "base64url").toString("utf8"),
        ) as unknown;
        if (!isPayload(decoded)) return null;
        payload = decoded;
      } catch {
        return null;
      }

      // A token naming a keyId verifies only under that key; an
      // unnamed token may verify under any trusted key.
      const trusted = options.publicKeys();
      const candidates =
        payload.keyId !== undefined && payload.keyId !== ""
          ? trusted.filter((key) => key.keyId === payload.keyId)
          : trusted;
      if (candidates.length === 0) return null;

      const signature = Buffer.from(signatureSegment, "base64url");
      if (signature.length !== 64) return null;
      const signedInput = Buffer.from(`v1.${payloadSegment}`, "ascii");
      let validSignature = false;
      for (const candidate of candidates) {
        const publicKey = publicKeyFromRaw(candidate.keyB64url);
        if (!publicKey) continue;
        try {
          if (verifySignature(null, signedInput, publicKey, signature)) {
            validSignature = true;
            break;
          }
        } catch {
          // Try the next trusted key.
        }
      }
      if (!validSignature) return null;

      if (payload.profileId !== profileId) return null;
      if (!config.scopes.includes(payload.scope as StreamScope)) return null;

      const nowSeconds = Math.floor(now() / 1000);
      if (payload.exp <= nowSeconds) return null;

      return { scope: payload.scope as StreamScope };
    },
  };
}

function isPayload(value: unknown): value is StreamTokenPayload {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.profileId !== "string" ||
    typeof record.scope !== "string" ||
    typeof record.exp !== "number" ||
    !Number.isFinite(record.exp)
  ) {
    return false;
  }
  if (record.keyId !== undefined && typeof record.keyId !== "string") return false;
  return true;
}

function publicKeyFromRaw(keyB64url: string): KeyObject | null {
  const raw = Buffer.from(keyB64url, "base64url");
  if (raw.length !== 32) return null;
  try {
    return createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
  } catch {
    return null;
  }
}

export interface DataPlaneDeps {
  service: {
    get(id: string): Promise<ProfileRecord | null>;
    snapshotTokenFor(id: string): string | undefined;
  };
  runtime: { connect(ref: string, service: ServiceName): Promise<Channel> };
  verifier: StreamTokenVerifier;
}

export interface DataPlaneHandlers {
  http(context: Context): Promise<Response>;
  upgrade(request: IncomingMessage, socket: Socket, head: Buffer): Promise<void>;
}

export function createDataPlaneHandlers(deps: DataPlaneDeps): DataPlaneHandlers {
  async function http(context: Context): Promise<Response> {
    const request = context.req.raw;
    const url = new URL(request.url);
    const parsed = parseProxyPath(url.pathname);
    if (!parsed) {
      dataPlaneDebug("data-plane", "http_reject", {
        reason: "bad_path",
        path: url.pathname,
      });
      return errorJson(404, "not found", "NOT_FOUND");
    }
    const config = PORT_CONFIG.get(parsed.port);
    if (!config) {
      dataPlaneDebug("data-plane", "http_reject", {
        reason: "unknown_port",
        path: url.pathname,
      });
      return errorJson(404, "unknown proxy port", "NOT_FOUND");
    }

    const token = request.headers.get(STREAM_TOKEN_HEADER) ?? "";
    const verified = deps.verifier.verify(token, parsed.profileId, parsed.port);
    dataPlaneDebug("data-plane", "http_token", {
      profileId: parsed.profileId,
      port: parsed.port,
      ok: verified !== null,
    });
    if (!verified) return errorJson(401, "invalid stream token", "UNAUTHENTICATED");

    let record: ProfileRecord | null;
    try {
      record = await deps.service.get(parsed.profileId);
    } catch {
      return errorJson(502, "upstream unavailable", "UNAVAILABLE");
    }
    if (!record) return errorJson(404, "profile not found", "NOT_FOUND");

    let channel: Channel;
    try {
      channel = await deps.runtime.connect(`fp-${parsed.profileId}`, config.service);
    } catch {
      return errorJson(502, "upstream unavailable", "UNAVAILABLE");
    }

    const headers = new Headers(request.headers);
    headers.delete(STREAM_TOKEN_HEADER);
    if (parsed.port === PORTS.kasmvnc) {
      headers.delete("referer");
      headers.set(
        "authorization",
        verified.scope === "watch"
          ? await kasmWatchAuth(record.kasmPassword)
          : kasmControlAuth(record.kasmPassword),
      );
    } else if (parsed.port === PORTS.sidecar) {
      const snapshotToken = deps.service.snapshotTokenFor(parsed.profileId);
      if (snapshotToken !== undefined) {
        headers.set("x-snapshot-token", snapshotToken);
      }
    }

    const containerPath = containerPathFor(parsed.port, parsed.rest);
    try {
      const init: RequestInit & { duplex?: string } = {
        method: request.method,
        headers,
      };
      if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
        init.body = request.body;
        init.duplex = "half";
      }
      const response = await channel.fetch(
        new Request(`http://data-plane${containerPath}${url.search}`, init),
      );
      dataPlaneDebug("data-plane", "http_result", {
        profileId: parsed.profileId,
        port: parsed.port,
        path: containerPath,
        status: response.status,
      });
      return response;
    } catch {
      return errorJson(502, "upstream unavailable", "UNAVAILABLE");
    }
  }

  async function upgrade(
    request: IncomingMessage,
    socket: Socket,
    head: Buffer,
  ): Promise<void> {
    const parsedUrl = new URL(request.url ?? "/", "http://data-plane");
    const parsed = parseProxyPath(parsedUrl.pathname);
    if (!parsed) {
      dataPlaneDebug("data-plane", "upgrade_reject", {
        reason: "bad_path",
        url: (request.url ?? "").split("?")[0],
      });
      socket.destroy();
      return;
    }
    dataPlaneDebug("data-plane", "upgrade_received", {
      url: parsedUrl.pathname,
      profileId: parsed.profileId,
      port: parsed.port,
      path: parsed.rest,
    });
    const config = PORT_CONFIG.get(parsed.port);
    if (!config) {
      dataPlaneDebug("data-plane", "upgrade_reject", {
        reason: "unknown_port",
        port: parsed.port,
      });
      socket.destroy();
      return;
    }

    const tokenHeader = request.headers[STREAM_TOKEN_HEADER];
    const token = Array.isArray(tokenHeader) ? (tokenHeader[0] ?? "") : (tokenHeader ?? "");
    const verified = deps.verifier.verify(token, parsed.profileId, parsed.port);
    dataPlaneDebug("data-plane", "upgrade_token", {
      profileId: parsed.profileId,
      port: parsed.port,
      ok: verified !== null,
      scope: verified?.scope ?? null,
    });
    if (!verified) {
      socket.end(
        "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }

    let record: ProfileRecord | null;
    try {
      record = await deps.service.get(parsed.profileId);
    } catch {
      dataPlaneDebug("data-plane", "upgrade_reject", {
        reason: "profile_lookup_failed",
      });
      socket.destroy();
      return;
    }
    if (!record) {
      dataPlaneDebug("data-plane", "upgrade_reject", {
        reason: "profile_not_found",
        profileId: parsed.profileId,
      });
      socket.destroy();
      return;
    }

    const headers: Record<string, string> = {};
    if (parsed.port === PORTS.kasmvnc) {
      headers.authorization =
        verified.scope === "watch"
          ? await kasmWatchAuth(record.kasmPassword)
          : kasmControlAuth(record.kasmPassword);
    }
    for (const key of [
      "sec-websocket-key",
      "sec-websocket-protocol",
      "sec-websocket-version",
      "sec-websocket-extensions",
    ]) {
      const value = request.headers[key];
      if (typeof value === "string") headers[key] = value;
    }
    headers.host = request.headers.host ?? "localhost";
    // WS Origin rule is per-service: KasmVNC refuses upgrades without
    // an Origin header, while CDP rejects handshakes carrying one.
    // Forward the caller's Origin to KasmVNC (synthesize a loopback
    // Origin when absent, since cloud relays strip it); never forward
    // an Origin to any other service.
    if (parsed.port === PORTS.kasmvnc) {
      const callerOrigin = request.headers.origin;
      headers.origin =
        typeof callerOrigin === "string" && callerOrigin !== ""
          ? callerOrigin
          : "http://127.0.0.1:6901";
      delete headers.referer;
    } else {
      delete headers.origin;
    }

    const containerPath =
      parsed.port === PORTS.cdp
        ? parsed.rest.startsWith("/devtools/")
          ? parsed.rest
          : cdpContainerPath(parsed.rest)
        : containerPathFor(parsed.port, parsed.rest);

    dataPlaneDebug("data-plane", "upgrade_upstream_request", {
      service: config.service,
      containerPath,
      headers: headerDigest(headers),
    });
    try {
      const channel = await deps.runtime.connect(`fp-${parsed.profileId}`, config.service);
      let upstream: SocketChannel;
      try {
        upstream = await openUpstreamUpgrade(channel, containerPath, headers);
      } catch (error) {
        dataPlaneDebug("data-plane", "upgrade_reject", {
          reason: "upstream_open_failed",
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      const web = Duplex.toWeb(socket) as SocketChannel;
      if (head.length) {
        const writer = upstream.writable.getWriter();
        await writer.write(head);
        writer.releaseLock();
      }
      let statusLogged = false;
      const statusWatcher = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (!statusLogged) {
            statusLogged = true;
            const raw =
              typeof chunk === "string"
                ? chunk
                : Buffer.from(chunk).toString("latin1");
            const lineEnd = raw.indexOf("\r\n");
            const statusLine = (lineEnd === -1 ? raw : raw.slice(0, lineEnd)).slice(
              0,
              200,
            );
            dataPlaneDebug("data-plane", "upgrade_upstream_response", {
              profileId: parsed.profileId,
              port: parsed.port,
              statusLine,
            });
          }
          controller.enqueue(chunk);
        },
      });
      void Promise.all([
        upstream.readable
          .pipeThrough(statusWatcher)
          .pipeTo(web.writable)
          .catch(() => socket.destroy()),
        web.readable.pipeTo(upstream.writable).catch(() => socket.destroy()),
      ]);
    } catch {
      socket.destroy();
    }
  }

  return { http, upgrade };
}

interface ParsedProxyPath {
  profileId: string;
  port: number;
  rest: string;
}

const PROXY_PATH = /^\/proxy\/([^/]+)\/(\d+)(\/.*)?$/;

function parseProxyPath(pathname: string): ParsedProxyPath | null {
  const match = PROXY_PATH.exec(pathname);
  if (!match) return null;
  const rawProfileId = match[1];
  const rawPort = match[2];
  if (!rawProfileId || !rawPort) return null;
  let profileId: string;
  try {
    profileId = decodeURIComponent(rawProfileId);
  } catch {
    return null;
  }
  return { profileId, port: Number(rawPort), rest: match[3] ?? "/" };
}

function containerPathFor(port: number, rest: string): string {
  const path = rest === "" ? "/" : rest;
  if (port === PORTS.cdp && path.startsWith("/ws/")) {
    return cdpContainerPath(path);
  }
  return path;
}

function errorJson(code: number, message: string, status: string): Response {
  return new Response(JSON.stringify({ error: { code, message, status } }), {
    status: code,
    headers: { "content-type": "application/json" },
  });
}
