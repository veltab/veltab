/**
 * In-memory fake NodeLink cloud hub for tests, served by Bun.serve
 * on port 0. It implements registration, blob transfer, the signed
 * WebSocket protocol, and helpers to push signed commands.
 */

import { generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import {
  isNodeLinkEventType,
  type NodeLinkEventPayloads,
  type NodeLinkFrame,
  type NodeLinkHeartbeatPayload,
  type NodeLinkOwnershipAssignment,
  type NodeLinkResult,
  type RegisterNodeRequest,
  type RegisterNodeResponse,
} from "@veltab/contract";
import { buildFrame, NonceCache, verifyInbound } from "../signing";

export interface FakeHubOptions {
  token?: string;
  heartbeatSeconds?: number;
}

interface PendingCommand {
  resolve: (result: NodeLinkResult<unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RecordedEvent {
  type: string;
  payload: unknown;
  frame: NodeLinkFrame;
}

export class FakeHub {
  readonly platformPublicKeyRaw: Buffer;
  readonly platformKeyId = "plat-1";
  private readonly platformPrivateKey: KeyObject;
  private readonly server: ReturnType<typeof Bun.serve>;
  private readonly token: string;
  private readonly heartbeatSeconds: number;
  private readonly wsSet = new Set<any>();
  private readonly nonceCache = new NonceCache();
  private readonly pendingCommands = new Map<string, PendingCommand>();

  registerCount = 0;
  helloCount = 0;
  registeredPublicKeyRaw: Buffer | null = null;
  lastRegisterRequest: RegisterNodeRequest | null = null;
  blobs = new Map<string, Uint8Array>();
  events: RecordedEvent[] = [];
  heartbeats: NodeLinkHeartbeatPayload[] = [];
  responsesReceived: NodeLinkFrame[] = [];
  assignments: NodeLinkOwnershipAssignment[] = [];
  autoAck = true;
  lastAckedSeq = 0;
  readonly url: string;

  constructor(options: FakeHubOptions = {}) {
    this.token = options.token ?? "vtr_test";
    this.heartbeatSeconds = options.heartbeatSeconds ?? 30;
    const pair = generateKeyPairSync("ed25519");
    this.platformPrivateKey = pair.privateKey;
    const spki = pair.publicKey.export({ format: "der", type: "spki" }) as Buffer;
    this.platformPublicKeyRaw = Buffer.from(spki.subarray(spki.length - 32));

    let hubRef: FakeHub | null = null;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request, srv) => {
        return hubRef!.handleFetch(request, srv, srv.upgrade.bind(srv));
      },
      websocket: {
        open: (ws: any) => {
          hubRef!.wsSet.add(ws);
        },
        close: (ws: any) => {
          hubRef!.wsSet.delete(ws);
        },
        message: (ws: any, raw: string | Uint8Array) => {
          const text =
            typeof raw === "string" ? raw : new TextDecoder().decode(raw);
          hubRef!.handleWsMessage(ws, text);
        },
      },
    });
    this.server = server;
    this.url = `http://127.0.0.1:${server.port}`;
    hubRef = this;
  }

  private async handleFetch(
    request: Request,
    server: any,
    upgrade: (req: Request, opts: unknown) => boolean,
  ): Promise<Response | undefined> {
    const url = new URL(request.url);
    let path = url.pathname;
    if (path.startsWith("/api/")) path = path.slice(4);

    if (request.method === "POST" && path === "/v1/nodes:register") {
      const body = (await request.json()) as RegisterNodeRequest;
      this.lastRegisterRequest = body;
      if (body.registrationToken !== this.token) {
        return Response.json(
          {
            error: {
              code: 401,
              status: "UNAUTHENTICATED",
              message: "NODE_REGISTRATION_TOKEN_INVALID",
            },
          },
          { status: 401 },
        );
      }
      this.registerCount += 1;
      this.registeredPublicKeyRaw = Buffer.from(body.publicKey, "base64url");
      const response: RegisterNodeResponse = {
        nodeId: "node-test-1",
        hostname: "n-node-test-1.veltab.app",
        platformPublicKey: this.platformPublicKeyRaw.toString("base64url"),
        platformKeyId: this.platformKeyId,
        protocolVersion: 1,
        minProtocolVersion: 1,
        heartbeatIntervalSeconds: this.heartbeatSeconds,
      };
      return Response.json(response);
    }

    if (path.startsWith("/blobs/")) {
      const name = decodeURIComponent(path.slice("/blobs/".length));
      if (request.method === "PUT") {
        const bytes = new Uint8Array(await request.arrayBuffer());
        this.blobs.set(name, bytes);
        return new Response(null, { status: 200 });
      }
      if (request.method === "GET") {
        const bytes = this.blobs.get(name);
        if (!bytes) return new Response("not found", { status: 404 });
        return new Response(bytes, { status: 200 });
      }
    }

    if (path === "/v1/nodes:link") {
      const nodeId = url.searchParams.get("node");
      if (!nodeId) return new Response("missing node", { status: 400 });
      const upgraded = upgrade(request, { data: { nodeId } });
      if (upgraded) return undefined;
      return new Response("upgrade failed", { status: 400 });
    }

    void server;
    return new Response("not found", { status: 404 });
  }

  private handleWsMessage(ws: any, text: string): void {
    let frame: NodeLinkFrame;
    try {
      frame = JSON.parse(text) as NodeLinkFrame;
    } catch {
      return;
    }
    const nodeKey = this.registeredPublicKeyRaw;
    if (!nodeKey) return;
    const reason = verifyInbound(frame, nodeKey, this.nonceCache, Date.now());
    if (reason !== null) return;

    if (frame.type === "hello" && frame.id !== undefined) {
      this.helloCount += 1;
      const result: NodeLinkResult<unknown> = {
        ok: true,
        result: {
          accepted: true,
          protocolVersion: 1,
          minProtocolVersion: 1,
          platformKeyId: this.platformKeyId,
          serverTime: new Date().toISOString(),
          assignments: this.assignments,
        },
      };
      const response = buildFrame(this.platformPrivateKey, "hello", result, frame.id);
      ws.send(JSON.stringify(response));
      return;
    }

    if (frame.type === "heartbeat") {
      this.heartbeats.push(frame.payload as NodeLinkHeartbeatPayload);
      return;
    }

    if (isNodeLinkEventType(frame.type)) {
      this.events.push({ type: frame.type, payload: frame.payload, frame });
      if (this.autoAck) {
        const seq = (frame.payload as { seq?: unknown }).seq;
        if (typeof seq === "number") {
          this.lastAckedSeq = Math.max(this.lastAckedSeq, seq);
          const ack = buildFrame(this.platformPrivateKey, "events.ack", {
            ackedSeq: this.lastAckedSeq,
          });
          ws.send(JSON.stringify(ack));
        }
      }
      return;
    }

    if (frame.id !== undefined) {
      this.responsesReceived.push(frame);
      const pending = this.pendingCommands.get(frame.id);
      if (pending) {
        this.pendingCommands.delete(frame.id);
        clearTimeout(pending.timer);
        pending.resolve(frame.payload as NodeLinkResult<unknown>);
      }
    }
  }

  sendCommand(type: string, payload: unknown): Promise<NodeLinkResult<unknown>> {
    const ws = this.activeSocket();
    if (!ws) return Promise.reject(new Error("fake hub has no active node socket"));
    const id = randomBytes(9).toString("base64url");
    const frame = buildFrame(this.platformPrivateKey, type, payload, id);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id);
        reject(new Error(`fake hub command ${type} (${id}) timed out`));
      }, 5_000);
      this.pendingCommands.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify(frame));
    });
  }

  sendRaw(frame: NodeLinkFrame | string): void {
    const ws = this.activeSocket();
    if (!ws) throw new Error("fake hub has no active node socket");
    ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  closeSockets(): void {
    const sockets = [...this.wsSet];
    this.wsSet.clear();
    for (const ws of sockets) {
      try {
        if (typeof ws.terminate === "function") ws.terminate();
        else ws.close();
      } catch {
        // Already closed.
      }
    }
  }

  private activeSocket(): any | null {
    const sockets = [...this.wsSet];
    return sockets[sockets.length - 1] ?? null;
  }

  eventsOfType<T extends keyof NodeLinkEventPayloads>(
    type: T,
  ): (NodeLinkEventPayloads[T] & { seq: number })[] {
    return this.events
      .filter((event) => event.type === type)
      .map((event) => event.payload as NodeLinkEventPayloads[T] & { seq: number });
  }

  stop(): void {
    for (const pending of this.pendingCommands.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("fake hub stopped"));
    }
    this.pendingCommands.clear();
    this.closeSockets();
    this.server.stop(true);
  }
}
