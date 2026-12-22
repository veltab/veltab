/**
 * NodeLink v1 client: registration, node-initiated WSS control
 * channel, signed hello/heartbeat/event frames, inbound command
 * dispatch, event resend on reconnect, and exponential reconnect
 * backoff.
 */

import { randomBytes } from "node:crypto";
import {
  isNodeLinkCommandType,
  isNodeLinkStreamType,
  NODELINK_LIMITS,
  NODELINK_PROTOCOL_VERSION,
  type NodeLinkCapabilitiesPayload,
  type NodeLinkErrorReason,
  type NodeLinkEventType,
  type NodeLinkFrame,
  type NodeLinkHelloPayload,
  type NodeLinkHelloResult,
  type NodeLinkHeartbeatPayload,
  type NodeLinkResult,
  type NodeLinkEventsAckPayload,
  type NodeLinkRequestFrame,
  type NodeLinkStreamPayloads,
} from "@veltab/contract";
import type { ServerConfig } from "../local/config";
import type { EventStore } from "./events";
import { EventStore as DefaultEventStore } from "./events";
import {
  loadRegistration,
  retirePlatformKey,
  saveRegistration,
  updatePlatformKey,
  type NodeIdentity,
  type RegistrationState,
} from "./identity";
import { registerNode, RegistrationError } from "./register";
import {
  buildFrame,
  frameError,
  NonceCache,
  verifyInbound,
} from "./signing";
import type { DataRelayClientPort } from "./data-relay";
import type { CommandExecutor } from "./executor";

export interface NodeLinkStatus {
  connected: boolean;
  nodeId?: string;
  registered?: boolean;
}

export interface NodeLinkClientOptions {
  config: ServerConfig["cloud"];
  dataDir: string;
  agentVersion: string;
  identity: NodeIdentity;
  helloFacts(): Promise<NodeLinkHelloPayload>;
  runningSet(): Promise<{ profileId: string; since: string }[]>;
  freeSlots(): Promise<number>;
  executor: CommandExecutor;
  /** Stream-frame router for the WP6-B data relay. */
  dataRelay?: DataRelayClientPort;
  audit: {
    record(entry: { actor: string; action: string; detail?: string | null }): Promise<void>;
  };
  events?: EventStore;
  fetchImpl?: typeof fetch;
  webSocketImpl?: typeof WebSocket;
  backoffBaseMs?: number;
  onStatus?(status: NodeLinkStatus): void;
}

interface PendingHello {
  id: string;
  resolve: (frame: NodeLinkFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_BACKOFF_MS = 30_000;

export class NodeLinkClient {
  readonly eventStore: EventStore;
  private readonly opts: NodeLinkClientOptions;
  private readonly nonceCache = new NonceCache();
  private registration: RegistrationState | null;
  private ws: WebSocket | null = null;
  private wsOpen = false;
  private reconciled = false;
  private started = false;
  private stopped = false;
  private loopPromise: Promise<void> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pendingHello: PendingHello | null = null;
  private forceCloseConnection: (() => void) | null = null;
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeSleep: (() => void) | null = null;
  private readonly registeredPromise: Promise<RegistrationState | null>;
  private resolveRegistered: ((state: RegistrationState | null) => void) | null = null;

  constructor(opts: NodeLinkClientOptions) {
    this.opts = opts;
    this.eventStore = opts.events ?? new DefaultEventStore(opts.dataDir);
    if (opts.dataRelay) {
      const relay = opts.dataRelay;
      // The result frame must reach the cloud before its trailing
      // data.fetchChunk events, so the client flushes them right after
      // sending that result.
      relay.onResultSent = (frameId) => relay.outboundChunks(frameId);
    }
    opts.executor.addPlatformKeyRotationHandler((publicKey, keyId) => {
      this.applyPlatformKeyRotation(publicKey, keyId);
    });
    opts.executor.addPlatformKeyRetirementHandler((keyId) => {
      this.applyPlatformKeyRetirement(keyId);
    });
    this.registration = loadRegistration(opts.dataDir);
    if (this.registration) {
      this.registeredPromise = Promise.resolve(this.registration);
    } else {
      this.registeredPromise = new Promise((resolve) => {
        this.resolveRegistered = resolve;
      });
    }
  }

  get nodeId(): string | null {
    return this.registration?.nodeId ?? null;
  }

  get connected(): boolean {
    return this.wsOpen && this.reconciled;
  }

  /** Resolves with the active registration, or null when registration fails. */
  whenRegistered(): Promise<RegistrationState | null> {
    return this.registeredPromise;
  }

  /** Launch the background connection loop without blocking the caller. */
  async start(): Promise<void> {
    if (this.started) return;
    if (!this.registration && !this.opts.config.registrationToken) {
      throw new Error(
        "nodelink: no saved registration and CLOUD_REGISTRATION_TOKEN is empty",
      );
    }
    this.started = true;
    this.stopped = false;
    this.loopPromise = this.runLoop();
  }

  /** Stop reconnecting, heartbeats, and close the active socket. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearHeartbeat();
    this.cancelSleep();
    const force = this.forceCloseConnection;
    this.forceCloseConnection = null;
    const ws = this.ws;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Already closed.
      }
    }
    force?.();
    if (force === null) {
      this.rejectPendingHello();
      if (this.ws === ws) {
        this.ws = null;
        this.wsOpen = false;
        this.reconciled = false;
      }
    }
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
      this.loopPromise = null;
    }
    this.started = false;
  }

  /** Append an event and send it immediately when the channel is ready. */
  emitEvent(type: NodeLinkEventType, payloadWithoutSeq: unknown): unknown {
    const payload = this.eventStore.append(type, payloadWithoutSeq);
    if (this.ws && this.wsOpen && this.reconciled) {
      const frame = buildFrame(
        this.opts.identity.privateKey,
        type,
        payload,
      );
      this.sendWs(this.ws, JSON.stringify(frame));
    }
    return payload;
  }

  /**
   * Emit an ephemeral event (stream frames: data.wsData, data.wsClose,
   * data.fetchChunk). Assigns the next seq from the shared counter but
   * never enters the resend buffer and never persists; dropped silently
   * when the channel is not ready (stale stream frames must not replay
   * after reconnect).
   */
  emitEphemeralEvent(type: NodeLinkEventType, payloadWithoutSeq: unknown): unknown {
    const seq = this.eventStore.nextSeq();
    const record =
      payloadWithoutSeq !== null && typeof payloadWithoutSeq === "object"
        ? (payloadWithoutSeq as Record<string, unknown>)
        : {};
    const payload = { ...record, seq };
    if (this.ws && this.wsOpen && this.reconciled) {
      const frame = buildFrame(this.opts.identity.privateKey, type, payload);
      this.sendWs(this.ws, JSON.stringify(frame));
    }
    return payload;
  }

  /** Report a capability change as a signed capabilities event. */
  async notifyCapabilitiesChanged(): Promise<void> {
    const facts = await this.opts.helloFacts();
    const payload: NodeLinkCapabilitiesPayload = {
      engines: facts.engines,
      capacity: facts.capacity,
      caps: facts.caps,
      imagesPresent: facts.imagesPresent,
    };
    this.emitEvent("capabilities", payload);
  }

  /** Apply a platform signing key rotation from node.update. */
  applyPlatformKeyRotation(publicKey: string, keyId: string): void {
    if (!this.registration) return;
    if (
      this.registration.platformPublicKey === publicKey &&
      this.registration.platformKeyId === keyId
    ) {
      return;
    }
    this.registration = updatePlatformKey(
      this.opts.dataDir,
      this.registration,
      publicKey,
      keyId,
    );
  }

  /** Drop a retired platform signing key from the trusted set. */
  applyPlatformKeyRetirement(keyId: string): void {
    if (!this.registration) return;
    if (this.registration.previousPlatformKeyId !== keyId) return;
    this.registration = retirePlatformKey(
      this.opts.dataDir,
      this.registration,
      keyId,
    );
  }

  // ----------------------------------------------------------------
  // Connection loop

  private async runLoop(): Promise<void> {
    let attempt = 0;
    while (!this.stopped) {
      if (!this.registration) {
        const token = this.opts.config.registrationToken;
        if (!token) {
          this.resolveRegisteredState(null);
          return;
        }
        try {
          const facts = await this.opts.helloFacts();
          const reg = await registerNode({
            apiBase: this.opts.config.apiBase,
            token,
            name: this.opts.config.nodeName || undefined,
            key: this.opts.identity,
            agentVersion: this.opts.agentVersion,
            engines: facts.engines,
            fetchImpl: this.opts.fetchImpl,
          });
          this.registration = reg;
          saveRegistration(this.opts.dataDir, reg);
          attempt = 0;
          this.resolveRegisteredState(reg);
        } catch (error) {
          if (error instanceof RegistrationError && error.status === 401) {
            console.error(
              "veltab nodelink: NODE_REGISTRATION_TOKEN_INVALID: 令牌无效/过期/已用，联系管理员重新签发",
            );
            this.resolveRegisteredState(null);
            this.opts.onStatus?.({ connected: false, registered: false });
            this.stopped = true;
            return;
          }
          console.error(
            `veltab nodelink: registration failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          await this.sleepBackoff(attempt);
          attempt = Math.min(attempt + 1, 10);
          continue;
        }
      }

      const registration = this.registration;
      let wasReady = false;
      try {
        wasReady = await this.connectOnce(registration);
      } catch (error) {
        console.error(
          `veltab nodelink: connect failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (this.stopped) break;
      if (wasReady) attempt = 0;
      await this.sleepBackoff(attempt);
      if (!wasReady) attempt = Math.min(attempt + 1, 10);
    }
  }

  private resolveRegisteredState(state: RegistrationState | null): void {
    const resolve = this.resolveRegistered;
    this.resolveRegistered = null;
    resolve?.(state);
  }

  private async sleepBackoff(attempt: number): Promise<void> {
    if (this.stopped) return;
    const base = this.opts.backoffBaseMs ?? 1_000;
    const exponential = Math.min(base * 2 ** Math.min(attempt, 10), MAX_BACKOFF_MS);
    const jitter = exponential * (Math.random() * 0.4 - 0.2);
    const delay = Math.max(0, Math.round(exponential + jitter));
    await new Promise<void>((resolve) => {
      this.wakeSleep = resolve;
      this.sleepTimer = setTimeout(() => {
        this.sleepTimer = null;
        this.wakeSleep = null;
        resolve();
      }, delay);
    });
  }

  private cancelSleep(): void {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    const wake = this.wakeSleep;
    this.wakeSleep = null;
    wake?.();
  }

  private connectionUrl(registration: RegistrationState): string {
    const base = new URL(this.opts.config.apiBase);
    base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
    const prefix = base.pathname.replace(/\/+$/, "");
    base.pathname = `${prefix}/v1/nodes:link`;
    base.search = "";
    base.searchParams.set("node", registration.nodeId);
    return base.toString();
  }

  private async connectOnce(registration: RegistrationState): Promise<boolean> {
    const WebSocketImpl =
      this.opts.webSocketImpl ??
      (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!WebSocketImpl) throw new Error("no global WebSocket available");
    const url = this.connectionUrl(registration);
    const ws = new WebSocketImpl(url);
    this.ws = ws;
    this.wsOpen = false;
    this.reconciled = false;
    let wasReady = false;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        this.forceCloseConnection = null;
        this.onConnectionClosed(ws, registration);
        resolve();
      };
      this.forceCloseConnection = (): void => {
        try {
          ws.close();
        } catch {
          // Already closed.
        }
        finish();
      };

      ws.addEventListener("open", () => {
        if (this.ws !== ws || this.stopped) {
          try {
            ws.close();
          } catch {
            // Ignore.
          }
          return;
        }
        this.wsOpen = true;
        void this.performHello(ws, registration)
          .then(() => {
            wasReady = true;
          })
          .catch((error: unknown) => {
            console.error(
              `veltab nodelink: hello failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            try {
              ws.close();
            } catch {
              // Ignore.
            }
          });
      });
      ws.addEventListener("message", (event: MessageEvent) => {
        void this.handleMessage(ws, event.data);
      });
      ws.addEventListener("close", () => finish());
      ws.addEventListener("error", () => {
        try {
          ws.close();
        } catch {
          // Ignore.
        }
        finish();
      });
    });
    return wasReady;
  }

  private onConnectionClosed(ws: WebSocket, registration: RegistrationState): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.wsOpen = false;
    this.reconciled = false;
    this.clearHeartbeat();
    this.rejectPendingHello();
    this.opts.dataRelay?.closeAll();
    this.opts.onStatus?.({ connected: false, nodeId: registration.nodeId });
  }

  private rejectPendingHello(message = "nodelink connection closed"): void {
    const pending = this.pendingHello;
    this.pendingHello = null;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
  }

  private async performHello(ws: WebSocket, registration: RegistrationState): Promise<void> {
    const facts = await this.opts.helloFacts();
    if (this.ws !== ws || !this.wsOpen) return;
    const id = randomBytes(9).toString("base64url");
    const helloFrame = buildFrame(
      this.opts.identity.privateKey,
      "hello",
      facts,
      id,
    );
    const responsePromise = new Promise<NodeLinkFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingHello?.id === id) this.pendingHello = null;
        reject(new Error("nodelink hello timed out"));
      }, NODELINK_LIMITS.requestTimeoutMs);
      this.pendingHello = { id, resolve, reject, timer };
    });
    this.sendWs(ws, JSON.stringify(helloFrame));
    const responseFrame = await responsePromise;
    const result = responseFrame.payload as NodeLinkResult<NodeLinkHelloResult>;
    if (!result || typeof result !== "object" || !("ok" in result)) {
      throw new Error("invalid hello response payload");
    }
    if (!result.ok) {
      throw new Error(
        `hello rejected: ${result.error.reason}: ${result.error.message}`,
      );
    }
    const helloResult = result.result;
    if (NODELINK_PROTOCOL_VERSION < helloResult.minProtocolVersion) {
      console.warn(
        `veltab nodelink: protocol version ${NODELINK_PROTOCOL_VERSION} is below cloud minimum ${helloResult.minProtocolVersion}`,
      );
    }
    if (this.ws !== ws || !this.wsOpen) return;
    const reconciled = await this.opts.executor.reconcile(helloResult.assignments ?? []);
    if (this.ws !== ws || !this.wsOpen) return;
    this.emitEvent("node.reconciled", {
      kept: reconciled.kept,
      destroyed: reconciled.destroyed,
      orphansDestroyed: reconciled.orphansDestroyed,
      orphanRecordsRemoved: reconciled.orphanRecordsRemoved,
      twinsReaped: reconciled.twinsReaped,
    });
    this.flushPending(ws);
    this.reconciled = true;
    this.startHeartbeat(ws, registration.heartbeatIntervalSeconds);
    this.opts.onStatus?.({ connected: true, nodeId: registration.nodeId });
  }

  private flushPending(ws: WebSocket): void {
    for (const entry of this.eventStore.pendingEvents()) {
      if (this.ws !== ws || !this.wsOpen) return;
      const frame = buildFrame(
        this.opts.identity.privateKey,
        entry.type,
        entry.payload,
      );
      this.sendWs(ws, JSON.stringify(frame));
    }
  }

  private sendWs(ws: WebSocket, text: string): void {
    try {
      ws.send(text);
    } catch {
      // Socket closed between checks; reconnect/resend handles it.
    }
  }

  // ----------------------------------------------------------------
  // Heartbeat

  private startHeartbeat(ws: WebSocket, intervalSeconds: number): void {
    this.clearHeartbeat();
    const intervalMs = Math.max(1, intervalSeconds) * 1_000;
    const tick = (): void => {
      if (this.ws !== ws || !this.wsOpen) return;
      void this.sendHeartbeat(ws);
    };
    tick();
    this.heartbeatTimer = setInterval(tick, intervalMs);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async sendHeartbeat(ws: WebSocket): Promise<void> {
    try {
      const running = await this.opts.runningSet();
      const freeSlots = await this.opts.freeSlots();
      if (this.ws !== ws || !this.wsOpen) return;
      const payload: NodeLinkHeartbeatPayload = {
        running,
        runningCount: running.length,
        freeSlots,
      };
      const frame = buildFrame(
        this.opts.identity.privateKey,
        "heartbeat",
        payload,
      );
      this.sendWs(ws, JSON.stringify(frame));
    } catch (error) {
      console.error(
        `veltab nodelink: heartbeat failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // ----------------------------------------------------------------
  // Inbound frames

  private async handleMessage(ws: WebSocket, data: unknown): Promise<void> {
    if (this.ws !== ws) return;
    let text: string;
    if (typeof data === "string") {
      text = data;
    } else if (data instanceof ArrayBuffer) {
      text = new TextDecoder().decode(new Uint8Array(data));
    } else if (ArrayBuffer.isView(data)) {
      text = new TextDecoder().decode(
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      );
    } else if (typeof Blob !== "undefined" && data instanceof Blob) {
      text = await data.text();
    } else {
      ws.close(1009);
      return;
    }
    if (Buffer.byteLength(text, "utf8") > NODELINK_LIMITS.maxFrameBytes) {
      ws.close(1009);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      ws.close(1009);
      return;
    }
    if (!isFrameShape(parsed)) {
      ws.close(1009);
      return;
    }
    const frame = parsed;

    const registration = this.registration;
    if (!registration) return;
    const publicKeyRaw = Buffer.from(registration.platformPublicKey, "base64url");
    let reason = verifyInbound(frame, publicKeyRaw, this.nonceCache, Date.now());
    if (reason === "NODELINK_SIGNATURE_INVALID" && registration.previousPlatformPublicKey) {
      // Rotation overlap: the cloud may still be signing with the
      // key this node just rotated out. verifyInbound records the
      // nonce only on success, so retrying under the previous key
      // cannot double-spend it.
      const previousRaw = Buffer.from(
        registration.previousPlatformPublicKey,
        "base64url",
      );
      reason = verifyInbound(frame, previousRaw, this.nonceCache, Date.now());
    }
    if (reason !== null) {
      await this.handleVerifyFailure(ws, frame, reason);
      return;
    }

    if (
      frame.type === "hello" &&
      frame.id !== undefined &&
      this.pendingHello?.id === frame.id
    ) {
      const pending = this.pendingHello;
      this.pendingHello = null;
      clearTimeout(pending.timer);
      pending.resolve(frame);
      return;
    }

    if (frame.type === "events.ack") {
      const ack = frame.payload as NodeLinkEventsAckPayload | undefined;
      if (ack && typeof ack.ackedSeq === "number") {
        this.eventStore.ack(ack.ackedSeq);
      }
      return;
    }

    if (frame.id === undefined && isNodeLinkStreamType(frame.type)) {
      this.routeStreamFrame(frame.type, frame.payload);
      return;
    }

    if (frame.id !== undefined && isNodeLinkCommandType(frame.type)) {
      if (!this.reconciled) {
        this.sendErrorResponse(
          ws,
          frame.type,
          frame.id,
          "NODELINK_NOT_RECONCILED",
          "node has not completed reconciliation",
        );
        return;
      }
      void this.executeCommand(ws, frame as NodeLinkRequestFrame);
    }
  }

  private routeStreamFrame(type: string, rawPayload: unknown): void {
    const relay = this.opts.dataRelay;
    if (!relay) return;
    if (rawPayload === null || typeof rawPayload !== "object") return;
    const payload = rawPayload as Record<string, unknown>;
    if (typeof payload.streamId !== "string" && typeof payload.refId !== "string") {
      return;
    }
    if (type === "data.wsData") {
      if (typeof payload.streamId !== "string") return;
      relay.writeWs(payload as unknown as NodeLinkStreamPayloads["data.wsData"]);
      return;
    }
    if (type === "data.wsClose") {
      if (typeof payload.streamId !== "string") return;
      relay.closeWs(payload as unknown as NodeLinkStreamPayloads["data.wsClose"]);
      return;
    }
    if (type === "data.fetchChunk") {
      if (typeof payload.refId !== "string") return;
      relay.addFetchChunk(payload as unknown as NodeLinkStreamPayloads["data.fetchChunk"]);
    }
  }

  private async handleVerifyFailure(
    ws: WebSocket,
    frame: NodeLinkFrame,
    reason: NodeLinkErrorReason,
  ): Promise<void> {
    const isHelloResponse =
      frame.type === "hello" &&
      frame.id !== undefined &&
      this.pendingHello?.id === frame.id;
    if (isHelloResponse) {
      await this.opts.audit.record({
        actor: "cloud",
        action: "nodelink.rejected",
        detail: JSON.stringify({ type: frame.type, reason }),
      });
      console.error(`veltab nodelink: hello response rejected: ${reason}`);
      this.rejectPendingHello(`hello response verification failed: ${reason}`);
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      return;
    }
    if (reason === "NODELINK_UNKNOWN_TYPE") {
      if (frame.id !== undefined) {
        this.sendErrorResponse(
          ws,
          frame.type,
          frame.id,
          reason,
          `unknown frame type ${frame.type}`,
        );
      }
      return;
    }
    await this.opts.audit.record({
      actor: "cloud",
      action: "nodelink.rejected",
      detail: JSON.stringify({ type: frame.type, reason }),
    });
  }

  private sendErrorResponse(
    ws: WebSocket,
    type: string,
    id: string,
    reason: NodeLinkErrorReason,
    message: string,
  ): void {
    if (this.ws !== ws || !this.wsOpen) return;
    const response = buildFrame(
      this.opts.identity.privateKey,
      type,
      { ok: false, error: frameError(reason, message) } satisfies NodeLinkResult<unknown>,
      id,
    );
    this.sendWs(ws, JSON.stringify(response));
  }

  private async executeCommand(
    ws: WebSocket,
    frame: NodeLinkRequestFrame,
  ): Promise<void> {
    const result = await this.opts.executor.execute(
      frame.type as Parameters<CommandExecutor["execute"]>[0],
      frame.id,
      frame.payload,
    );
    if (this.ws !== ws || !this.wsOpen) return;
    const response = buildFrame(
      this.opts.identity.privateKey,
      frame.type,
      result,
      frame.id,
    );
    this.sendWs(ws, JSON.stringify(response));
    if (frame.type === "data.fetch") {
      this.opts.dataRelay?.onResultSent?.(frame.id);
    }
  }
}

function isFrameShape(value: unknown): value is NodeLinkFrame {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.type !== "string") return false;
  if (typeof candidate.ts !== "number") return false;
  if (typeof candidate.nonce !== "string") return false;
  if (typeof candidate.sig !== "string") return false;
  if (candidate.id !== undefined && typeof candidate.id !== "string") return false;
  return true;
}
