/**
 * NodeLink data relay (WP6-B): executes cloud-initiated data-plane
 * HTTP and WebSocket requests against the agent's own loopback data
 * plane, whose stream-token verification is unchanged. Stream events
 * emitted from here are ephemeral and never enter the resend buffer.
 */

import {
  NODELINK_LIMITS,
  PORTS,
  type NodeLinkCommandPayloads,
  type NodeLinkCommandResults,
  type NodeLinkEventType,
  type NodeLinkStreamPayloads,
} from "@veltab/contract";
import WsWebSocket from "ws";
import { dataPlaneDebug, headerDigest } from "./debug-log";
import { NodeLinkError } from "./signing";

const DEFAULT_ASSEMBLY_TIMEOUT_MS = 30_000;

/**
 * Hop-by-hop handshake headers that belong to the caller's upgrade
 * request. The ws client generates its own handshake, so forwarding
 * these duplicates produces an inconsistent upstream upgrade.
 */
const HOP_BY_HOP_HANDSHAKE_HEADERS = new Set([
  "host",
  "connection",
  "upgrade",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-protocol",
  "sec-websocket-extensions",
]);

function sanitizeHandshakeHeaders(
  headers: [string, string][],
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [name, value] of headers) {
    if (HOP_BY_HOP_HANDSHAKE_HEADERS.has(name.toLowerCase())) continue;
    sanitized[name] = value;
  }
  return sanitized;
}

function underlyingErrorMessage(event: unknown): string | undefined {
  if (event instanceof Error) return event.message || undefined;
  if (typeof event !== "object" || event === null) return undefined;
  const record = event as { error?: unknown; message?: unknown };
  if (record.error instanceof Error && record.error.message !== "") {
    return record.error.message;
  }
  if (typeof record.message === "string" && record.message !== "") {
    return record.message;
  }
  if (typeof record.error === "string" && record.error !== "") {
    return record.error;
  }
  return undefined;
}

function closeDetail(event: { code?: unknown; reason?: unknown }): string | undefined {
  const parts: string[] = [];
  if (typeof event.code === "number") parts.push(`code ${event.code}`);
  if (typeof event.reason === "string" && event.reason !== "") {
    parts.push(event.reason);
  }
  return parts.length > 0 ? parts.join(": ") : undefined;
}

/** Minimal structural surface the data relay needs from a WebSocket. */
export interface RelayWebSocket {
  addEventListener(type: string, listener: (event: Event) => void): void;
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
}

export interface RelayWebSocketImpl {
  new (
    url: string,
    protocols?: string[],
    options?: { headers?: Record<string, string> },
  ): RelayWebSocket;
}

function requestedProtocols(headers: [string, string][]): string[] | undefined {
  const protocols: string[] = [];
  for (const [name, value] of headers) {
    if (name.toLowerCase() !== "sec-websocket-protocol") continue;
    for (const part of value.split(",")) {
      const protocol = part.trim();
      if (protocol !== "") protocols.push(protocol);
    }
  }
  return protocols.length > 0 ? protocols : undefined;
}

export interface DataRelayOptions {
  /** Loopback data-plane listen port (the agent's LISTEN_ADDR port). */
  agentPort: number;
  /** Ephemeral event sink wired to NodeLinkClient.emitEphemeralEvent. */
  sendEvent(type: NodeLinkEventType, payload: unknown): void;
  /** Test seam; defaults to the `ws` package WebSocket. */
  webSocketImpl?: RelayWebSocketImpl;
  /** Test seam; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Test seam for chunking; defaults to NODELINK_LIMITS.dataChunkBase64Chars. */
  chunkBase64Chars?: number;
  /** Test seam for body assembly timeout; defaults to 30 s. */
  assemblyTimeoutMs?: number;
}

/** Narrow surface the NodeLink client routes inbound stream frames to. */
export interface DataRelayClientPort {
  writeWs(frame: NodeLinkStreamPayloads["data.wsData"]): void;
  closeWs(frame: NodeLinkStreamPayloads["data.wsClose"]): void;
  addFetchChunk(frame: NodeLinkStreamPayloads["data.fetchChunk"]): void;
  outboundChunks(frameId: string): void;
  closeAll(): void;
  /**
   * Client hook invoked right after the data.fetch result frame is
   * sent on the wire: the client flushes queued response chunks by
   * calling outboundChunks(frameId). Chunks must follow the result.
   */
  onResultSent: ((frameId: string) => void) | null;
}

/** Narrow surface the command executor delegates data commands to. */
export interface DataRelayExecutorPort {
  fetchCommand(
    frameId: string,
    payload: NodeLinkCommandPayloads["data.fetch"],
  ): Promise<NodeLinkCommandResults["data.fetch"]>;
  wsOpenCommand(
    payload: NodeLinkCommandPayloads["data.wsOpen"],
  ): Promise<NodeLinkCommandResults["data.wsOpen"]>;
}

interface PendingFetch {
  chunks: string[];
  expected: number;
  filled: number;
  resolve: (bodyBase64: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class DataRelay implements DataRelayClientPort, DataRelayExecutorPort {
  private readonly agentPort: number;
  private readonly sendEvent: DataRelayOptions["sendEvent"];
  private readonly webSocketImpl: RelayWebSocketImpl;
  private readonly fetchImpl?: typeof fetch;
  private readonly chunkBase64Chars: number;
  private readonly assemblyTimeoutMs: number;
  private readonly pendingFetches = new Map<string, PendingFetch>();
  private readonly streams = new Map<string, RelayWebSocket>();
  private readonly openingStreams = new Set<string>();
  private readonly outbound = new Map<string, string[]>();
  private lifecycle = 0;

  /**
   * Registered by NodeLinkClient: called with the frameId right after
   * the data.fetch result frame has been sent, so the queued
   * data.fetchChunk events follow it in order.
   */
  onResultSent: ((frameId: string) => void) | null = null;

  constructor(options: DataRelayOptions) {
    this.agentPort = options.agentPort;
    this.sendEvent = options.sendEvent;
    this.webSocketImpl =
      options.webSocketImpl ?? (WsWebSocket as unknown as RelayWebSocketImpl);
    this.fetchImpl = options.fetchImpl;
    this.chunkBase64Chars =
      options.chunkBase64Chars ?? NODELINK_LIMITS.dataChunkBase64Chars;
    this.assemblyTimeoutMs =
      options.assemblyTimeoutMs ?? DEFAULT_ASSEMBLY_TIMEOUT_MS;
  }

  /** Execute a data.fetch command against the loopback data plane. */
  async fetchCommand(
    frameId: string,
    payload: NodeLinkCommandPayloads["data.fetch"],
  ): Promise<NodeLinkCommandResults["data.fetch"]> {
    const bodyBase64 = await this.assembleBody(frameId, payload);
    const method = payload.method;
    const upperMethod = method.toUpperCase();
    const hasBody =
      payload.bodyBase64 !== undefined || (payload.bodyChunks ?? 1) > 1;
    const init: RequestInit & { duplex?: string } = {
      method,
      headers: new Headers(payload.headers),
    };
    if (hasBody && upperMethod !== "GET" && upperMethod !== "HEAD") {
      init.body = Buffer.from(bodyBase64, "base64") as unknown as BodyInit;
      init.duplex = "half";
    }
    const url = `http://127.0.0.1:${this.agentPort}/proxy/${payload.profileId}/${payload.port}${payload.path}`;
    const fetchImpl = this.fetchImpl ?? fetch;
    const response = await fetchImpl(url, init);
    dataPlaneDebug("data-relay", "fetch_result", {
      profileId: payload.profileId,
      port: payload.port,
      path: payload.path,
      method: payload.method,
      status: response.status,
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    const responseBase64 = bytes.toString("base64");
    const headers: [string, string][] = [];
    response.headers.forEach((value, key) => {
      headers.push([key, value]);
    });
    if (responseBase64.length > this.chunkBase64Chars) {
      const total = Math.ceil(responseBase64.length / this.chunkBase64Chars);
      const rest: string[] = [];
      for (let index = 1; index < total; index++) {
        rest.push(
          responseBase64.slice(
            index * this.chunkBase64Chars,
            (index + 1) * this.chunkBase64Chars,
          ),
        );
      }
      this.outbound.set(frameId, rest);
      return {
        status: response.status,
        headers,
        bodyBase64: responseBase64.slice(0, this.chunkBase64Chars),
        bodyChunks: total,
      };
    }
    return {
      status: response.status,
      headers,
      bodyBase64: responseBase64,
    };
  }

  /**
   * Flush the response chunks queued for a data.fetch frame. Called by
   * the client after the result frame has been sent so the events
   * follow it in order. Sends nothing for an unknown or already-flushed id.
   */
  outboundChunks(frameId: string): void {
    const rest = this.outbound.get(frameId);
    if (!rest) return;
    this.outbound.delete(frameId);
    for (let index = 0; index < rest.length; index++) {
      this.sendEvent("data.fetchChunk", {
        refId: frameId,
        index: index + 1,
        dataBase64: rest[index]!,
      });
    }
  }

  /** Execute a data.wsOpen command: dial loopback and bridge frames. */
  async wsOpenCommand(
    payload: NodeLinkCommandPayloads["data.wsOpen"],
  ): Promise<NodeLinkCommandResults["data.wsOpen"]> {
    const { streamId } = payload;
    if (this.streams.has(streamId) || this.openingStreams.has(streamId)) {
      throw new NodeLinkError(
        "NODELINK_INVALID_PAYLOAD",
        `stream ${streamId} is already open`,
      );
    }
    const url = `ws://127.0.0.1:${this.agentPort}/proxy/${payload.profileId}/${payload.port}${payload.path}`;
    const generation = this.lifecycle;
    const protocols =
      requestedProtocols(payload.headers) ??
      (payload.port === PORTS.kasmvnc ? ["binary"] : undefined);
    const sanitizedHeaders = sanitizeHandshakeHeaders(payload.headers);
    dataPlaneDebug("data-relay", "ws_open_attempt", {
      streamId,
      profileId: payload.profileId,
      port: payload.port,
      // Query strings can carry scoped tokens; log the path only.
      path: payload.path.split("?")[0],
      url: url.split("?")[0],
      headers: headerDigest(sanitizedHeaders),
    });
    this.openingStreams.add(streamId);
    let ws: RelayWebSocket;
    try {
      ws = new this.webSocketImpl(url, protocols, {
        headers: sanitizedHeaders,
      });
    } catch (error) {
      this.openingStreams.delete(streamId);
      throw error;
    }

    let isOpen = false;
    let closedEmitted = false;
    let resolveOpen: (() => void) | null = null;
    let rejectOpen: ((error: Error) => void) | null = null;
    const opened = new Promise<void>((resolve, reject) => {
      resolveOpen = resolve;
      rejectOpen = reject;
    });

    const finalize = (
      code?: number,
      reason?: string,
      closeSocket = false,
    ): void => {
      if (closedEmitted || !isOpen) return;
      closedEmitted = true;
      if (this.streams.get(streamId) === ws) {
        this.streams.delete(streamId);
        const closePayload: NodeLinkStreamPayloads["data.wsClose"] = { streamId };
        if (typeof code === "number") closePayload.code = code;
        if (typeof reason === "string" && reason !== "") closePayload.reason = reason;
        this.sendEvent("data.wsClose", closePayload);
      }
      if (closeSocket) {
        try {
          ws.close();
        } catch {
          // Already closed.
        }
      }
    };

    ws.addEventListener("open", () => {
      dataPlaneDebug("data-relay", "ws_open_ok", { streamId });
      isOpen = true;
      resolveOpen?.();
      resolveOpen = null;
      rejectOpen = null;
    });
    ws.addEventListener("message", (event: Event) => {
      if (!isOpen || this.streams.get(streamId) !== ws) return;
      this.forwardWsMessage(streamId, (event as MessageEvent).data);
    });
    ws.addEventListener("close", (event: Event) => {
      const closeEvent = event as Event & { code?: unknown; reason?: unknown };
      if (!isOpen) {
        const detail = closeDetail(closeEvent);
        rejectOpen?.(
          new Error(
            `data relay websocket ${streamId} closed before open${detail ? `: ${detail}` : ""}`,
          ),
        );
        rejectOpen = null;
        resolveOpen = null;
        return;
      }
      finalize(
        typeof closeEvent.code === "number" ? closeEvent.code : undefined,
        typeof closeEvent.reason === "string" ? closeEvent.reason : undefined,
      );
    });
    ws.addEventListener("error", (event: Event) => {
      if (!isOpen) {
        const detail = underlyingErrorMessage(event);
        rejectOpen?.(
          new Error(
            `data relay websocket ${streamId} failed to open${detail ? `: ${detail}` : ""}`,
          ),
        );
        rejectOpen = null;
        resolveOpen = null;
        return;
      }
      finalize(undefined, undefined, true);
    });

    try {
      await opened;
    } catch (error) {
      dataPlaneDebug("data-relay", "ws_open_error", {
        streamId,
        message: error instanceof Error ? error.message : String(error),
      });
      this.openingStreams.delete(streamId);
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      throw error;
    }
    this.openingStreams.delete(streamId);
    if (generation !== this.lifecycle || this.streams.has(streamId)) {
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      throw new NodeLinkError(
        "NODELINK_INVALID_PAYLOAD",
        `stream ${streamId} is no longer available`,
      );
    }
    this.streams.set(streamId, ws);
    return { ok: true };
  }

  /** Forward one cloud→node stream frame to the loopback socket. */
  writeWs(frame: NodeLinkStreamPayloads["data.wsData"]): void {
    const ws = this.streams.get(frame.streamId);
    if (!ws) return;
    try {
      if (typeof frame.dataText === "string") {
        ws.send(frame.dataText);
      } else if (typeof frame.dataBase64 === "string") {
        ws.send(Buffer.from(frame.dataBase64, "base64"));
      }
    } catch {
      // Socket closed between lookups; the close event handles cleanup.
    }
  }

  /** Close one loopback socket initiated by the cloud. */
  closeWs(frame: NodeLinkStreamPayloads["data.wsClose"]): void {
    const ws = this.streams.get(frame.streamId);
    if (!ws) return;
    this.streams.delete(frame.streamId);
    try {
      if (typeof frame.code === "number") {
        ws.close(frame.code, frame.reason ?? "");
      } else {
        ws.close();
      }
    } catch {
      // Already closed.
    }
  }

  /** Accept one remaining data.fetch request body chunk. */
  addFetchChunk(frame: NodeLinkStreamPayloads["data.fetchChunk"]): void {
    const pending = this.pendingFetches.get(frame.refId);
    if (!pending) return;
    if (typeof frame.dataBase64 !== "string") return;
    if (
      !Number.isSafeInteger(frame.index) ||
      frame.index < 1 ||
      frame.index >= pending.expected
    ) {
      return;
    }
    if (pending.chunks[frame.index] !== undefined) return;
    pending.chunks[frame.index] = frame.dataBase64;
    pending.filled += 1;
    if (pending.filled === pending.expected) {
      clearTimeout(pending.timer);
      this.pendingFetches.delete(frame.refId);
      pending.resolve(pending.chunks.join(""));
    }
  }

  /**
   * Called by the client when the NodeLink socket drops: close every
   * loopback stream and reject in-flight body assemblies.
   */
  closeAll(): void {
    this.lifecycle += 1;
    for (const [streamId, ws] of [...this.streams]) {
      this.streams.delete(streamId);
      try {
        ws.close();
      } catch {
        // Already closed.
      }
    }
    for (const [refId, pending] of [...this.pendingFetches]) {
      this.pendingFetches.delete(refId);
      clearTimeout(pending.timer);
      pending.reject(
        new Error("nodelink disconnected during data.fetch body assembly"),
      );
    }
    this.outbound.clear();
    this.openingStreams.clear();
  }

  private assembleBody(
    frameId: string,
    payload: NodeLinkCommandPayloads["data.fetch"],
  ): Promise<string> {
    const expected = payload.bodyChunks ?? 1;
    if (!Number.isSafeInteger(expected) || expected <= 1) {
      return Promise.resolve(payload.bodyBase64 ?? "");
    }
    if (this.pendingFetches.has(frameId)) {
      return Promise.reject(
        new Error(`duplicate data.fetch frame ${frameId} during body assembly`),
      );
    }
    return new Promise<string>((resolve, reject) => {
      const chunks: string[] = [];
      chunks[0] = payload.bodyBase64 ?? "";
      const timer = setTimeout(() => {
        if (this.pendingFetches.get(frameId) === entry) {
          this.pendingFetches.delete(frameId);
        }
        reject(new Error(`data.fetch body assembly timed out for ${frameId}`));
      }, this.assemblyTimeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      const entry: PendingFetch = {
        chunks,
        expected,
        filled: 1,
        resolve,
        reject,
        timer,
      };
      this.pendingFetches.set(frameId, entry);
    });
  }

  private forwardWsMessage(streamId: string, data: unknown): void {
    if (typeof data === "string") {
      this.sendEvent("data.wsData", { streamId, dataText: data });
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.sendEvent("data.wsData", {
        streamId,
        dataBase64: Buffer.from(data).toString("base64"),
      });
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this.sendEvent("data.wsData", {
        streamId,
        dataBase64: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString(
          "base64",
        ),
      });
      return;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      void data.arrayBuffer().then((buffer) => {
        this.sendEvent("data.wsData", {
          streamId,
          dataBase64: Buffer.from(buffer).toString("base64"),
        });
      });
    }
  }
}
