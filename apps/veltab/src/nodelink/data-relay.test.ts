import { describe, expect, spyOn, test } from "bun:test";
import type {
  NodeLinkCommandPayloads,
  NodeLinkEventType,
  NodeLinkStreamPayloads,
} from "@veltab/contract";
import { DataRelay, type RelayWebSocketImpl } from "./data-relay";

type Listener = (event: unknown) => void;

class FakeWebSocket {
  static created: FakeWebSocket[] = [];

  readonly listeners = new Map<string, Listener[]>();
  readonly sent: Array<string | Uint8Array> = [];
  readonly protocols: string[] | undefined;
  readonly options: unknown;
  closed: { code?: number; reason?: string } | null = null;

  constructor(
    readonly url: string,
    protocols?: string[],
    options?: unknown,
  ) {
    this.protocols = protocols;
    this.options = options;
    FakeWebSocket.created.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = { code, reason };
    this.dispatch("close", { code: code ?? 1005, reason: reason ?? "" });
  }

  triggerOpen(): void {
    this.dispatch("open", {});
  }

  triggerMessage(data: string | Uint8Array): void {
    this.dispatch("message", { data });
  }

  triggerClose(code: number, reason: string): void {
    this.closed = { code, reason };
    this.dispatch("close", { code, reason });
  }

  triggerError(event: unknown = {}): void {
    this.dispatch("error", event);
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

interface RecordedEvent {
  type: string;
  payload: unknown;
}

function makeRelay(overrides: {
  fetchImpl?: typeof fetch;
  webSocketImpl?: RelayWebSocketImpl;
  chunkBase64Chars?: number;
  agentPort?: number;
}) {
  const events: RecordedEvent[] = [];
  const relay = new DataRelay({
    agentPort: overrides.agentPort ?? 8080,
    sendEvent: (type: NodeLinkEventType, payload: unknown) => {
      events.push({ type, payload });
    },
    fetchImpl: overrides.fetchImpl,
    webSocketImpl: overrides.webSocketImpl,
    chunkBase64Chars: overrides.chunkBase64Chars,
  });
  return { relay, events };
}

function fetchPayload(
  overrides: Partial<NodeLinkCommandPayloads["data.fetch"]> = {},
): NodeLinkCommandPayloads["data.fetch"] {
  return {
    profileId: "p1",
    port: 9222,
    method: "GET",
    path: "/json/version?x=1",
    headers: [["x-veltab-stream-token", "tok"]],
    ...overrides,
  };
}

function wsOpenPayload(
  overrides: Partial<NodeLinkCommandPayloads["data.wsOpen"]> = {},
): NodeLinkCommandPayloads["data.wsOpen"] {
  return {
    streamId: "s1",
    profileId: "p1",
    port: 9222,
    path: "/devtools/page/1?x=1",
    headers: [
      ["x-veltab-stream-token", "tok"],
      ["origin", "http://example.test"],
    ],
    ...overrides,
  };
}

describe("DataRelay fetch", () => {
  test("round-trips a small body through the loopback proxy", async () => {
    let captured: { url: string; init: RequestInit & { duplex?: string } } | null =
      null;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      captured = {
        url: String(input),
        init: (init ?? {}) as RequestInit & { duplex?: string },
      };
      return new Response("resp-body", {
        status: 201,
        headers: [
          ["content-type", "text/plain"],
          ["x-upstream", "yes"],
        ],
      });
    }) as typeof fetch;
    const { relay, events } = makeRelay({ fetchImpl });

    const payload = fetchPayload({
      method: "POST",
      path: "/json/new?x=1",
      headers: [
        ["x-veltab-stream-token", "tok"],
        ["content-type", "application/json"],
      ],
      bodyBase64: Buffer.from("req-body").toString("base64"),
    });
    const result = await relay.fetchCommand("f1", payload);

    expect(captured).not.toBeNull();
    expect(captured!.url).toBe(
      "http://127.0.0.1:8080/proxy/p1/9222/json/new?x=1",
    );
    expect(captured!.init.method).toBe("POST");
    expect(captured!.init.duplex).toBe("half");
    expect(
      new Headers(captured!.init.headers).get("x-veltab-stream-token"),
    ).toBe("tok");
    expect(
      new Headers(captured!.init.headers).get("content-type"),
    ).toBe("application/json");
    expect(Buffer.from(captured!.init.body as BodyInit).toString()).toBe(
      "req-body",
    );

    expect(result.status).toBe(201);
    expect(result.bodyBase64).toBe(Buffer.from("resp-body").toString("base64"));
    expect(result.bodyChunks).toBeUndefined();
    expect(result.headers).toContainEqual(["x-upstream", "yes"]);
    expect(events).toHaveLength(0);
  });

  test("omits the body for GET and HEAD", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      captured = init ?? {};
      return new Response("ok");
    }) as typeof fetch;
    const { relay } = makeRelay({ fetchImpl });

    await relay.fetchCommand(
      "g1",
      fetchPayload({ method: "GET", bodyBase64: "aGk=" }),
    );
    expect(captured!.body).toBeUndefined();
    expect((captured as RequestInit & { duplex?: string }).duplex).toBeUndefined();

    await relay.fetchCommand(
      "g2",
      fetchPayload({ method: "HEAD", bodyBase64: "aGk=" }),
    );
    expect(captured!.body).toBeUndefined();
  });

  test("splits a large response into chunks emitted only after the result", async () => {
    const responseBytes = Buffer.from("0123456789abcdefghij"); // 28 base64 chars
    const fullBase64 = responseBytes.toString("base64");
    expect(fullBase64.length).toBeGreaterThan(8);
    const fetchImpl = (async () =>
      new Response(responseBytes, { status: 200 })) as unknown as typeof fetch;
    const { relay, events } = makeRelay({ fetchImpl, chunkBase64Chars: 8 });
    relay.onResultSent = (frameId) => relay.outboundChunks(frameId);

    const result = await relay.fetchCommand("f2", fetchPayload());
    const expectedChunks = Math.ceil(fullBase64.length / 8);
    expect(result.bodyChunks).toBe(expectedChunks);
    expect(result.bodyBase64).toBe(fullBase64.slice(0, 8));
    expect(events).toHaveLength(0);

    relay.onResultSent("f2");
    expect(events).toHaveLength(expectedChunks - 1);
    const chunks = events.map((event, index) => {
      expect(event.type).toBe("data.fetchChunk");
      const payload = event.payload as NodeLinkStreamPayloads["data.fetchChunk"];
      expect(payload.refId).toBe("f2");
      expect(payload.index).toBe(index + 1);
      return payload.dataBase64;
    });
    expect((result.bodyBase64 ?? "") + chunks.join("")).toBe(fullBase64);

    relay.onResultSent("f2");
    expect(events).toHaveLength(expectedChunks - 1);
  });

  test("assembles a chunked request body from fetchChunk frames", async () => {
    const body = Buffer.from("chunked-request-body-payload");
    const fullBase64 = body.toString("base64");
    const chunks = [
      fullBase64.slice(0, 8),
      fullBase64.slice(8, 16),
      fullBase64.slice(16),
    ];
    let capturedBody: Uint8Array | null = null;
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      capturedBody = Buffer.from(init?.body as Uint8Array);
      return new Response("assembled", { status: 200 });
    }) as typeof fetch;
    const { relay } = makeRelay({ fetchImpl });

    const pending = relay.fetchCommand(
      "f3",
      fetchPayload({
        method: "PUT",
        path: "/upload",
        bodyBase64: chunks[0],
        bodyChunks: chunks.length,
      }),
    );
    await Promise.resolve();
    relay.addFetchChunk({ refId: "unknown", index: 1, dataBase64: "eA==" });
    relay.addFetchChunk({ refId: "f3", index: 1, dataBase64: chunks[1]! });
    relay.addFetchChunk({ refId: "f3", index: 2, dataBase64: chunks[2]! });
    const result = await pending;

    expect(Buffer.from(capturedBody!).toString()).toBe(body.toString());
    expect(result.bodyBase64).toBe(Buffer.from("assembled").toString("base64"));
  });

  test("logs fetch_result with the upstream status", async () => {
    const logs: Record<string, unknown>[] = [];
    const spy = spyOn(console, "log").mockImplementation((line: unknown) => {
      logs.push(JSON.parse(String(line)) as Record<string, unknown>);
    });
    try {
      const fetchImpl = (async () =>
        new Response("ok", { status: 202 })) as unknown as typeof fetch;
      const { relay } = makeRelay({ fetchImpl });
      await relay.fetchCommand("f-log", fetchPayload({ method: "POST", path: "/x" }));
    } finally {
      spy.mockRestore();
    }
    expect(logs.find((entry) => entry.event === "fetch_result")).toMatchObject({
      level: "debug",
      component: "data-relay",
      profileId: "p1",
      port: 9222,
      path: "/x",
      method: "POST",
      status: 202,
    });
  });

  test("loopback fetch errors are thrown so the executor returns an error result", async () => {
    const fetchImpl = (async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:8080");
    }) as unknown as typeof fetch;
    const { relay } = makeRelay({ fetchImpl });

    await expect(relay.fetchCommand("f4", fetchPayload())).rejects.toThrow(
      /ECONNREFUSED/,
    );
  });
});

describe("DataRelay websocket", () => {
  test("opens with headers, relays data in both directions, and emits close", async () => {
    FakeWebSocket.created = [];
    const { relay, events } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });
    const payload = wsOpenPayload();

    const opening = relay.wsOpenCommand(payload);
    const ws = FakeWebSocket.created[0]!;
    expect(ws.url).toBe(
      "ws://127.0.0.1:8080/proxy/p1/9222/devtools/page/1?x=1",
    );
    expect(ws.options).toEqual({
      headers: {
        "x-veltab-stream-token": "tok",
        origin: "http://example.test",
      },
    });
    ws.triggerOpen();
    await expect(opening).resolves.toEqual({ ok: true });

    ws.triggerMessage("hello from upstream");
    expect(events.at(-1)).toEqual({
      type: "data.wsData",
      payload: { streamId: "s1", dataText: "hello from upstream" },
    });
    expect(
      "dataBase64" in (events.at(-1)!.payload as Record<string, unknown>),
    ).toBe(false);

    const binary = Buffer.from([1, 2, 3, 255]);
    ws.triggerMessage(binary);
    expect(events.at(-1)).toEqual({
      type: "data.wsData",
      payload: { streamId: "s1", dataBase64: binary.toString("base64") },
    });
    expect(
      "dataText" in (events.at(-1)!.payload as Record<string, unknown>),
    ).toBe(false);

    relay.writeWs({ streamId: "s1", dataText: "to upstream" });
    expect(ws.sent.at(-1)).toBe("to upstream");
    relay.writeWs({ streamId: "s1", dataBase64: Buffer.from("bin").toString("base64") });
    expect(Buffer.from(ws.sent.at(-1) as Uint8Array).toString()).toBe("bin");

    ws.triggerClose(1000, "bye");
    expect(events.at(-1)).toEqual({
      type: "data.wsClose",
      payload: { streamId: "s1", code: 1000, reason: "bye" },
    });
  });

  test("passes wsOpen payload headers to the websocket constructor options", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });
    const payload = wsOpenPayload({
      streamId: "s-headers",
      headers: [
        ["x-veltab-stream-token", "stream-token-123"],
        ["origin", "http://example.test"],
        ["x-custom", "value"],
      ],
    });

    const opening = relay.wsOpenCommand(payload);
    const ws = FakeWebSocket.created[0]!;
    expect(ws.url).toBe(
      "ws://127.0.0.1:8080/proxy/p1/9222/devtools/page/1?x=1",
    );
    expect(ws.options).toEqual({
      headers: Object.fromEntries(payload.headers),
    });
    expect(
      (ws.options as { headers: Record<string, string> }).headers[
        "x-veltab-stream-token"
      ],
    ).toBe("stream-token-123");
    ws.triggerOpen();
    await expect(opening).resolves.toEqual({ ok: true });
  });

  test("drops caller hop-by-hop handshake headers and keeps end-to-end headers", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });
    const payload = wsOpenPayload({
      streamId: "s-sanitize",
      headers: [
        ["x-veltab-stream-token", "stream-token-123"],
        ["Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ=="],
        ["sec-websocket-version", "13"],
        ["Sec-WebSocket-Protocol", "binary"],
        ["sec-websocket-extensions", "permessage-deflate"],
        ["Upgrade", "websocket"],
        ["CONNECTION", "Upgrade"],
        ["Host", "relay.example.test"],
        ["authorization", "Bearer abc"],
        ["cookie", "sid=1"],
        ["user-agent", "test-agent"],
        ["origin", "http://example.test"],
      ],
    });

    const opening = relay.wsOpenCommand(payload);
    const ws = FakeWebSocket.created[0]!;
    expect(ws.options).toEqual({
      headers: {
        "x-veltab-stream-token": "stream-token-123",
        authorization: "Bearer abc",
        cookie: "sid=1",
        "user-agent": "test-agent",
        origin: "http://example.test",
      },
    });
    const forwarded = (ws.options as { headers: Record<string, string> }).headers;
    for (const dropped of [
      "host",
      "connection",
      "upgrade",
      "sec-websocket-key",
      "sec-websocket-version",
      "sec-websocket-protocol",
      "sec-websocket-extensions",
    ]) {
      expect(Object.keys(forwarded).some((name) => name.toLowerCase() === dropped)).toBe(
        false,
      );
    }
    ws.triggerOpen();
    await expect(opening).resolves.toEqual({ ok: true });
  });

  test("defaults KasmVNC to the binary subprotocol", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });

    const opening = relay.wsOpenCommand(
      wsOpenPayload({ streamId: "s-kasm", port: 6901, path: "/websockify" }),
    );
    const ws = FakeWebSocket.created[0]!;
    expect(ws.protocols).toEqual(["binary"]);
    ws.triggerOpen();
    await expect(opening).resolves.toEqual({ ok: true });
  });

  test("parses requested subprotocols from the upgrade headers", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });

    const opening = relay.wsOpenCommand(
      wsOpenPayload({
        streamId: "s-proto",
        headers: [
          ["x-veltab-stream-token", "tok"],
          ["Sec-WebSocket-Protocol", "binary, vnc"],
        ],
      }),
    );
    const ws = FakeWebSocket.created[0]!;
    expect(ws.protocols).toEqual(["binary", "vnc"]);
    expect(
      (ws.options as { headers: Record<string, string> }).headers[
        "Sec-WebSocket-Protocol"
      ],
    ).toBeUndefined();
    ws.triggerOpen();
    await expect(opening).resolves.toEqual({ ok: true });
  });

  test("passes no subprotocol for non-KasmVNC ports without a protocol header", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });

    const opening = relay.wsOpenCommand(
      wsOpenPayload({ streamId: "s-cdp", port: 9222 }),
    );
    const ws = FakeWebSocket.created[0]!;
    expect(ws.protocols).toBeUndefined();
    ws.triggerOpen();
    await expect(opening).resolves.toEqual({ ok: true });
  });

  test("pre-open socket errors surface the underlying error message", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });

    const opening = relay.wsOpenCommand(wsOpenPayload({ streamId: "s-error" }));
    const ws = FakeWebSocket.created[0]!;
    ws.triggerError({
      message: "Unexpected server response: 401",
      error: new Error("Unexpected server response: 401"),
    });

    await expect(opening).rejects.toThrow(
      "data relay websocket s-error failed to open: Unexpected server response: 401",
    );
  });

  test("pre-open closes surface the close code and reason", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });

    const opening = relay.wsOpenCommand(wsOpenPayload({ streamId: "s-close" }));
    const ws = FakeWebSocket.created[0]!;
    ws.triggerClose(1006, "upstream refused");

    await expect(opening).rejects.toThrow(
      "data relay websocket s-close closed before open: code 1006: upstream refused",
    );
  });

  test("duplicate streamId is rejected with an error result and closeWs closes", async () => {
    FakeWebSocket.created = [];
    const { relay, events } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
    });

    const first = relay.wsOpenCommand(wsOpenPayload({ streamId: "s2" }));
    const ws = FakeWebSocket.created[0]!;
    ws.triggerOpen();
    await expect(first).resolves.toEqual({ ok: true });

    await expect(
      relay.wsOpenCommand(wsOpenPayload({ streamId: "s2" })),
    ).rejects.toThrow(/already open/);

    const beforeClose = events.length;
    relay.closeWs({ streamId: "s2", code: 1001, reason: "done" });
    expect(ws.closed).toEqual({ code: 1001, reason: "done" });
    expect(events).toHaveLength(beforeClose);

    // The closed stream no longer accepts writes.
    relay.writeWs({ streamId: "s2", dataText: "late" });
    expect(ws.sent).toHaveLength(0);
  });

  test("unknown stream frames are dropped", () => {
    const { relay, events } = makeRelay({});
    expect(() => relay.writeWs({ streamId: "missing", dataText: "x" })).not.toThrow();
    expect(() =>
      relay.closeWs({ streamId: "missing", code: 1000, reason: "x" }),
    ).not.toThrow();
    expect(() =>
      relay.addFetchChunk({ refId: "missing", index: 1, dataBase64: "eA==" }),
    ).not.toThrow();
    expect(events).toHaveLength(0);
  });

  test("emits structured debug logs without raw header values", async () => {
    FakeWebSocket.created = [];
    const logs: Record<string, unknown>[] = [];
    const rawLines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((line: unknown) => {
      rawLines.push(String(line));
      logs.push(JSON.parse(String(line)) as Record<string, unknown>);
    });
    try {
      const { relay } = makeRelay({
        webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
      });
      const opening = relay.wsOpenCommand(
        wsOpenPayload({
          streamId: "s-log",
          headers: [
            ["x-veltab-stream-token", "secret-stream-token"],
            ["cookie", "sid=secret-cookie"],
          ],
        }),
      );
      const ws = FakeWebSocket.created[0]!;
      ws.triggerOpen();
      await opening;

      const openingFailed = relay.wsOpenCommand(
        wsOpenPayload({ streamId: "s-log-fail" }),
      );
      const wsFail = FakeWebSocket.created[1]!;
      wsFail.triggerError({ message: "Unexpected server response: 404" });
      await expect(openingFailed).rejects.toThrow(/404/);
    } finally {
      spy.mockRestore();
    }

    const attempt = logs.find((entry) => entry.event === "ws_open_attempt");
    expect(attempt).toMatchObject({
      level: "debug",
      component: "data-relay",
      event: "ws_open_attempt",
      streamId: "s-log",
      profileId: "p1",
      port: 9222,
      path: "/devtools/page/1",
      url: "ws://127.0.0.1:8080/proxy/p1/9222/devtools/page/1",
    });
    const headers = attempt!.headers as {
      name: string;
      len: number;
      sha256: string;
    }[];
    expect(headers.map((header) => header.name)).toEqual([
      "x-veltab-stream-token",
      "cookie",
    ]);
    expect(headers[0]).toMatchObject({ len: 19 });
    expect(headers[0]!.sha256).toMatch(/^[0-9a-f]{8}$/);
    expect(logs.some((entry) => entry.event === "ws_open_ok")).toBe(true);
    expect(logs.find((entry) => entry.event === "ws_open_error")).toMatchObject({
      streamId: "s-log-fail",
      message: expect.stringContaining("404"),
    });
    for (const line of rawLines) {
      expect(line).not.toContain("secret-stream-token");
      expect(line).not.toContain("secret-cookie");
    }
  });

  test("closeAll closes streams and rejects pending request assemblies", async () => {
    FakeWebSocket.created = [];
    const { relay } = makeRelay({
      webSocketImpl: FakeWebSocket as unknown as RelayWebSocketImpl,
      fetchImpl: (async () => new Response("never")) as unknown as typeof fetch,
    });
    const opening = relay.wsOpenCommand(wsOpenPayload({ streamId: "s3" }));
    const ws = FakeWebSocket.created[0]!;
    ws.triggerOpen();
    await opening;

    const pending = relay.fetchCommand(
      "f5",
      fetchPayload({ method: "POST", bodyBase64: "YQ==", bodyChunks: 2 }),
    );
    await Promise.resolve();
    relay.closeAll();
    expect(ws.closed).not.toBeNull();
    await expect(pending).rejects.toThrow(/disconnected/);
  });
});
