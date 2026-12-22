import { describe, expect, spyOn, test } from "bun:test";
import {
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import { Hono } from "hono";
import { PORTS } from "@veltab/contract";
import type { ProfileRecord } from "@veltab/browser";
import type { Channel, SocketChannel } from "@veltab/host";
import { kasmControlAuth, kasmWatchAuth } from "@veltab/gateway";
import {
  createDataPlaneHandlers,
  createStreamTokenVerifier,
  STREAM_TOKEN_HEADER,
  type StreamTokenPublicKey,
} from "./data-plane";

const NOW_MS = 1_700_000_000_000;
const NOW_SECONDS = Math.floor(NOW_MS / 1000);

interface TestKey {
  privateKey: KeyObject;
  publicKey: StreamTokenPublicKey;
}

function generateTestKey(keyId?: string): TestKey {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ format: "der", type: "spki" }) as Buffer;
  return {
    privateKey: pair.privateKey,
    publicKey: {
      keyB64url: Buffer.from(spki.subarray(spki.length - 32)).toString("base64url"),
      ...(keyId ? { keyId } : {}),
    },
  };
}

function signToken(
  privateKey: KeyObject,
  payload: { profileId: string; scope: string; exp: number; keyId?: string },
): string {
  const payloadSegment = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = sign(
    null,
    Buffer.from(`v1.${payloadSegment}`, "ascii"),
    privateKey,
  ).toString("base64url");
  return `v1.${payloadSegment}.${signature}`;
}

function makeRecord(id: string, overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  const now = new Date(NOW_MS).toISOString();
  return {
    id,
    displayName: `Profile ${id}`,
    seed: 123456,
    timezone: "UTC",
    language: "en-US",
    proxyUri: null,
    engine: "chromium",
    platform: "linux",
    screenOverride: null,
    extensions: [],
    kasmPassword: "kasm-secret",
    tags: [],
    startUrl: null,
    cameraPassthrough: false,
    idleStopMinutes: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

class RecordingChannel implements Channel {
  readonly requests: Request[] = [];
  readonly socketWrites: Uint8Array[] = [];

  constructor(
    private readonly respond: (request: Request) => Promise<Response> = async () =>
      new Response("upstream-ok", {
        status: 200,
        headers: { "x-upstream": "yes" },
      }),
    private readonly upgradeChunks: Uint8Array[] = [],
  ) {}

  async fetch(request: Request): Promise<Response> {
    this.requests.push(request);
    return this.respond(request);
  }

  async socket(): Promise<SocketChannel> {
    const writes = this.socketWrites;
    const chunks = this.upgradeChunks;
    return {
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          writes.push(chunk);
        },
      }),
    };
  }

  upgradeRequestText(): string {
    return this.socketWrites
      .map((chunk) => new TextDecoder().decode(chunk))
      .join("");
  }
}

function createTestApp(options: {
  verifier: ReturnType<typeof createStreamTokenVerifier>;
  records?: ProfileRecord[];
  connectError?: boolean;
  upgradeChunks?: Uint8Array[];
  snapshotTokenFor?: (id: string) => string | undefined;
}) {
  const records = options.records ?? [makeRecord("p1")];
  const channel = new RecordingChannel(undefined, options.upgradeChunks);
  let connectCalls = 0;
  const handlers = createDataPlaneHandlers({
    service: {
      get: async (id) => records.find((record) => record.id === id) ?? null,
      snapshotTokenFor: (id) => options.snapshotTokenFor?.(id),
    },
    runtime: {
      connect: async () => {
        connectCalls += 1;
        if (options.connectError) throw new Error("instance not running");
        return channel;
      },
    },
    verifier: options.verifier,
  });
  const app = new Hono();
  app.all("/proxy/:profileId/:port/*", handlers.http);
  app.all("/proxy/:profileId/:port", handlers.http);
  return {
    app,
    channel,
    upgrade: handlers.upgrade,
    get connectCalls() {
      return connectCalls;
    },
  };
}

describe("stream token verifier", () => {
  const key = generateTestKey("key-1");
  const verifier = createStreamTokenVerifier({
    publicKeys: () => [key.publicKey],
    now: () => NOW_MS,
  });
  const future = NOW_SECONDS + 60;

  test("accepts a valid token for the matching port, profile and scope", () => {
    const token = signToken(key.privateKey, {
      profileId: "p1",
      scope: "watch",
      exp: future,
      keyId: "key-1",
    });
    expect(verifier.verify(token, "p1", PORTS.kasmvnc)).toEqual({ scope: "watch" });
  });

  test("accepts both watch and control scopes on kasmvnc only", () => {
    const control = signToken(key.privateKey, {
      profileId: "p1",
      scope: "control",
      exp: future,
      keyId: "key-1",
    });
    expect(verifier.verify(control, "p1", PORTS.kasmvnc)).toEqual({ scope: "control" });

    const cdp = signToken(key.privateKey, {
      profileId: "p1",
      scope: "cdp",
      exp: future,
      keyId: "key-1",
    });
    expect(verifier.verify(cdp, "p1", PORTS.cdp)).toEqual({ scope: "cdp" });
    expect(verifier.verify(cdp, "p1", PORTS.kasmvnc)).toBeNull();
  });

  test("rejects expired tokens", () => {
    const token = signToken(key.privateKey, {
      profileId: "p1",
      scope: "watch",
      exp: NOW_SECONDS,
      keyId: "key-1",
    });
    expect(verifier.verify(token, "p1", PORTS.kasmvnc)).toBeNull();
  });

  test("rejects a tampered payload", () => {
    const token = signToken(key.privateKey, {
      profileId: "p1",
      scope: "watch",
      exp: future,
      keyId: "key-1",
    });
    const [version, , signature] = token.split(".") as [string, string, string];
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        profileId: "p2",
        scope: "control",
        exp: future,
        keyId: "key-1",
      }),
    ).toString("base64url");
    expect(
      verifier.verify(`${version}.${tamperedPayload}.${signature}`, "p1", PORTS.kasmvnc),
    ).toBeNull();
  });

  test("rejects wrong profile, scope for port, wrong key and keyId mismatch", () => {
    const token = signToken(key.privateKey, {
      profileId: "p1",
      scope: "watch",
      exp: future,
      keyId: "key-1",
    });
    expect(verifier.verify(token, "p2", PORTS.kasmvnc)).toBeNull();

    const wrongScope = signToken(key.privateKey, {
      profileId: "p1",
      scope: "camera",
      exp: future,
      keyId: "key-1",
    });
    expect(verifier.verify(wrongScope, "p1", PORTS.kasmvnc)).toBeNull();

    const other = generateTestKey("key-1");
    const wrongKey = signToken(other.privateKey, {
      profileId: "p1",
      scope: "watch",
      exp: future,
      keyId: "key-1",
    });
    expect(verifier.verify(wrongKey, "p1", PORTS.kasmvnc)).toBeNull();

    const mismatch = signToken(key.privateKey, {
      profileId: "p1",
      scope: "watch",
      exp: future,
      keyId: "key-2",
    });
    expect(verifier.verify(mismatch, "p1", PORTS.kasmvnc)).toBeNull();

    expect(verifier.verify(token, "p1", 12345)).toBeNull();
  });

  test("rejects when no platform key is available", () => {
    const empty = createStreamTokenVerifier({
      publicKeys: () => [],
      now: () => NOW_MS,
    });
    const token = signToken(key.privateKey, {
      profileId: "p1",
      scope: "watch",
      exp: future,
      keyId: "key-1",
    });
    expect(empty.verify(token, "p1", PORTS.kasmvnc)).toBeNull();
  });
});

describe("platform key rotation", () => {
  test("old-key tokens verify during the rotation overlap and fail after retirement", () => {
    const keyA = generateTestKey("key-a");
    const keyB = generateTestKey("key-b");
    let trusted = [keyA.publicKey];
    const verifier = createStreamTokenVerifier({
      publicKeys: () => trusted,
      now: () => NOW_MS,
    });
    const exp = NOW_SECONDS + 60;
    const tokenA = signToken(keyA.privateKey, {
      profileId: "p1",
      scope: "cdp",
      exp,
      keyId: "key-a",
    });
    const tokenB = signToken(keyB.privateKey, {
      profileId: "p1",
      scope: "cdp",
      exp,
      keyId: "key-b",
    });

    expect(verifier.verify(tokenA, "p1", PORTS.cdp)).toEqual({ scope: "cdp" });
    expect(verifier.verify(tokenB, "p1", PORTS.cdp)).toBeNull();
    // Rotation announced: the new key becomes current and the old
    // key stays trusted as the previous key — both tokens verify.
    trusted = [keyB.publicKey, keyA.publicKey];
    expect(verifier.verify(tokenA, "p1", PORTS.cdp)).toEqual({ scope: "cdp" });
    expect(verifier.verify(tokenB, "p1", PORTS.cdp)).toEqual({ scope: "cdp" });
    // Retirement drops the old key from the trusted set.
    trusted = [keyB.publicKey];
    expect(verifier.verify(tokenA, "p1", PORTS.cdp)).toBeNull();
    expect(verifier.verify(tokenB, "p1", PORTS.cdp)).toEqual({ scope: "cdp" });
  });
});

describe("data plane HTTP proxy", () => {
  const key = generateTestKey("key-1");
  const verifier = createStreamTokenVerifier({
    publicKeys: () => [key.publicKey],
    now: () => NOW_MS,
  });
  const exp = NOW_SECONDS + 60;

  function token(scope: string, profileId = "p1", keyId = "key-1"): string {
    return signToken(key.privateKey, { profileId, scope, exp, keyId });
  }

  test("kasmvnc forwards without referer/token and injects watch auth", async () => {
    const harness = createTestApp({ verifier });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.kasmvnc}/vnc.html?x=1`,
      {
        headers: {
          [STREAM_TOKEN_HEADER]: token("watch"),
          referer: "http://evil.example/",
        },
      },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("upstream-ok");
    expect(response.headers.get("x-upstream")).toBe("yes");
    expect(harness.channel.requests).toHaveLength(1);
    const forwarded = harness.channel.requests[0]!;
    expect(new URL(forwarded.url).pathname).toBe("/vnc.html");
    expect(new URL(forwarded.url).search).toBe("?x=1");
    expect(forwarded.headers.get("referer")).toBeNull();
    expect(forwarded.headers.get(STREAM_TOKEN_HEADER)).toBeNull();
    expect(forwarded.headers.get("authorization")).toBe(
      await kasmWatchAuth("kasm-secret"),
    );
  });

  test("kasmvnc control scope injects control auth and differs from watch", async () => {
    const harness = createTestApp({ verifier });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.kasmvnc}/websockify`,
      { headers: { [STREAM_TOKEN_HEADER]: token("control") } },
    );
    expect(response.status).toBe(200);
    const forwarded = harness.channel.requests[0]!;
    expect(forwarded.headers.get("authorization")).toBe(
      kasmControlAuth("kasm-secret"),
    );
    expect(forwarded.headers.get("authorization")).not.toBe(
      await kasmWatchAuth("kasm-secret"),
    );
  });

  test("bad token returns 401 JSON and never calls the runtime", async () => {
    const harness = createTestApp({ verifier });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.kasmvnc}/vnc.html`,
      { headers: { [STREAM_TOKEN_HEADER]: "not-a-token" } },
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: 401, message: "invalid stream token", status: "UNAUTHENTICATED" },
    });
    expect(harness.connectCalls).toBe(0);
    expect(harness.channel.requests).toHaveLength(0);
  });

  test("unknown port returns 404 and missing profile returns 404", async () => {
    const harness = createTestApp({ verifier });
    const unknownPort = await harness.app.request(
      `http://local/proxy/p1/9999/path`,
      { headers: { [STREAM_TOKEN_HEADER]: token("watch") } },
    );
    expect(unknownPort.status).toBe(404);

    const missing = await harness.app.request(
      `http://local/proxy/other/${PORTS.kasmvnc}/`,
      { headers: { [STREAM_TOKEN_HEADER]: token("watch", "other") } },
    );
    expect(missing.status).toBe(404);
    expect(harness.connectCalls).toBe(0);
  });

  test("connect failure maps to 502 JSON", async () => {
    const harness = createTestApp({ verifier, connectError: true });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.kasmvnc}/`,
      { headers: { [STREAM_TOKEN_HEADER]: token("watch") } },
    );
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: { code: number; status: string } };
    expect(body.error.code).toBe(502);
    expect(body.error.status).toBe("UNAVAILABLE");
  });

  test("cdp /json paths pass through unchanged and body is returned as-is", async () => {
    const harness = createTestApp({ verifier });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.cdp}/json/version`,
      { headers: { [STREAM_TOKEN_HEADER]: token("cdp") } },
    );
    expect(response.status).toBe(200);
    const forwarded = harness.channel.requests[0]!;
    expect(new URL(forwarded.url).pathname).toBe("/json/version");
    expect(await response.text()).toBe("upstream-ok");
  });

  test("sidecar forwards the registered snapshot token, overriding a caller header", async () => {
    const harness = createTestApp({
      verifier,
      snapshotTokenFor: (id) => (id === "p1" ? "sidecar-token-1" : undefined),
    });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.sidecar}/extensions`,
      {
        headers: {
          [STREAM_TOKEN_HEADER]: token("sidecar"),
          "x-snapshot-token": "forged-token",
        },
      },
    );
    expect(response.status).toBe(200);
    const forwarded = harness.channel.requests[0]!;
    expect(forwarded.headers.get("x-snapshot-token")).toBe("sidecar-token-1");
  });

  test("sidecar without a registered snapshot token does not inject the header", async () => {
    const harness = createTestApp({ verifier });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.sidecar}/extensions`,
      { headers: { [STREAM_TOKEN_HEADER]: token("sidecar") } },
    );
    expect(response.status).toBe(200);
    const forwarded = harness.channel.requests[0]!;
    expect(forwarded.headers.get("x-snapshot-token")).toBeNull();
  });

  test("non-sidecar ports do not receive the snapshot token header", async () => {
    const harness = createTestApp({
      verifier,
      snapshotTokenFor: () => "sidecar-token-1",
    });
    const response = await harness.app.request(
      `http://local/proxy/p1/${PORTS.kasmvnc}/vnc.html`,
      { headers: { [STREAM_TOKEN_HEADER]: token("watch") } },
    );
    expect(response.status).toBe(200);
    const forwarded = harness.channel.requests[0]!;
    expect(forwarded.headers.get("x-snapshot-token")).toBeNull();
  });
});

describe("data plane websocket upgrade proxy", () => {
  const key = generateTestKey("key-1");
  const verifier = createStreamTokenVerifier({
    publicKeys: () => [key.publicKey],
    now: () => NOW_MS,
  });
  const exp = NOW_SECONDS + 60;

  function token(scope: string, profileId = "p1", keyId = "key-1"): string {
    return signToken(key.privateKey, { profileId, scope, exp, keyId });
  }

  function parseUpgradeHeaders(raw: string): Record<string, string> {
    const [, ...lines] = raw.split("\r\n");
    const headers: Record<string, string> = {};
    for (const line of lines) {
      if (line === "") continue;
      const separator = line.indexOf(":");
      if (separator === -1) continue;
      headers[line.slice(0, separator).trim().toLowerCase()] = line
        .slice(separator + 1)
        .trim();
    }
    return headers;
  }

  async function captureUpgrade(
    url: string,
    headers: Record<string, string>,
  ): Promise<string> {
    const harness = createTestApp({ verifier });
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    const request = { url, headers } as unknown as IncomingMessage;
    await harness.upgrade(
      request,
      socket as unknown as Socket,
      Buffer.alloc(0),
    );
    socket.destroy();
    return harness.channel.upgradeRequestText();
  }

  async function runUpgrade(
    url: string,
    headers: Record<string, string>,
  ): Promise<Record<string, string>> {
    return parseUpgradeHeaders(await captureUpgrade(url, headers));
  }

  async function upgradeRequestLine(
    url: string,
    headers: Record<string, string>,
  ): Promise<string> {
    const raw = await captureUpgrade(url, headers);
    return raw.split("\r\n")[0] ?? "";
  }

  test("kasmvnc forwards the caller Origin and drops the referer", async () => {
    const headers = await runUpgrade(
      `/proxy/p1/${PORTS.kasmvnc}/websockify`,
      {
        [STREAM_TOKEN_HEADER]: token("watch"),
        origin: "https://veltab.app",
        referer: "https://veltab.app/console",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-version": "13",
      },
    );
    expect(headers.origin).toBe("https://veltab.app");
    expect(headers.referer).toBeUndefined();
    expect(headers.upgrade).toBe("websocket");
  });

  test("kasmvnc synthesizes a loopback Origin when the caller has none", async () => {
    const headers = await runUpgrade(
      `/proxy/p1/${PORTS.kasmvnc}/websockify`,
      { [STREAM_TOKEN_HEADER]: token("control") },
    );
    expect(headers.origin).toBe("http://127.0.0.1:6901");
  });

  test("upgrade logs the upstream status line and forwards chunks unchanged", async () => {
    const chunks = [
      new TextEncoder().encode(
        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n",
      ),
      new TextEncoder().encode("later-chunk"),
    ];
    const harness = createTestApp({ verifier, upgradeChunks: chunks });
    const written: Uint8Array[] = [];
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        written.push(chunk);
        callback();
      },
    });
    const logs: Record<string, unknown>[] = [];
    const rawLines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((line: unknown) => {
      rawLines.push(String(line));
      logs.push(JSON.parse(String(line)) as Record<string, unknown>);
    });
    try {
      const request = {
        url: `/proxy/p1/${PORTS.kasmvnc}/websockify`,
        headers: {
          [STREAM_TOKEN_HEADER]: token("watch"),
          origin: "https://veltab.app",
        },
      } as unknown as IncomingMessage;
      await harness.upgrade(request, socket as unknown as Socket, Buffer.alloc(0));
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      spy.mockRestore();
      socket.destroy();
    }
    expect(written).toHaveLength(2);
    expect(Buffer.from(written[0]!).equals(Buffer.from(chunks[0]!))).toBe(true);
    expect(Buffer.from(written[1]!).equals(Buffer.from(chunks[1]!))).toBe(true);

    expect(logs.find((entry) => entry.event === "upgrade_received")).toMatchObject({
      level: "debug",
      component: "data-plane",
      url: `/proxy/p1/${PORTS.kasmvnc}/websockify`,
      profileId: "p1",
      port: PORTS.kasmvnc,
      path: "/websockify",
    });
    expect(logs.find((entry) => entry.event === "upgrade_token")).toMatchObject({
      profileId: "p1",
      port: PORTS.kasmvnc,
      ok: true,
      scope: "watch",
    });
    const upstreamRequest = logs.find(
      (entry) => entry.event === "upgrade_upstream_request",
    )!;
    expect(upstreamRequest).toMatchObject({
      service: "kasmvnc",
      containerPath: "/websockify",
    });
    const headers = upstreamRequest.headers as { name: string }[];
    expect(headers.some((header) => header.name === "authorization")).toBe(true);
    const responseLogs = logs.filter(
      (entry) => entry.event === "upgrade_upstream_response",
    );
    expect(responseLogs).toHaveLength(1);
    expect(responseLogs[0]).toMatchObject({
      profileId: "p1",
      port: PORTS.kasmvnc,
      statusLine: "HTTP/1.1 404 Not Found",
    });
    const tokenValue = token("watch");
    for (const line of rawLines) {
      expect(line).not.toContain(tokenValue);
      expect(line).not.toContain("kasm-secret");
    }
  });

  test("cdp never forwards a caller Origin upstream", async () => {
    const headers = await runUpgrade(
      `/proxy/p1/${PORTS.cdp}/ws/page-1`,
      {
        [STREAM_TOKEN_HEADER]: token("cdp"),
        origin: "https://veltab.app",
      },
    );
    expect(headers.origin).toBeUndefined();
    expect(headers.upgrade).toBe("websocket");
  });

  test("cdp /devtools/ paths are forwarded without a duplicate prefix", async () => {
    const requestLine = await upgradeRequestLine(
      `/proxy/p1/${PORTS.cdp}/devtools/page/page-1`,
      { [STREAM_TOKEN_HEADER]: token("cdp") },
    );
    expect(requestLine).toBe("GET /devtools/page/page-1 HTTP/1.1");
  });

  test("cdp /ws/ paths keep the existing cdpContainerPath mapping", async () => {
    const pageLine = await upgradeRequestLine(
      `/proxy/p1/${PORTS.cdp}/ws/page/page-1`,
      { [STREAM_TOKEN_HEADER]: token("cdp") },
    );
    expect(pageLine).toBe("GET /devtools/page/page-1 HTTP/1.1");

    const devtoolsLine = await upgradeRequestLine(
      `/proxy/p1/${PORTS.cdp}/ws/devtools/page/page-1`,
      { [STREAM_TOKEN_HEADER]: token("cdp") },
    );
    expect(devtoolsLine).toBe("GET /devtools/devtools/page/page-1 HTTP/1.1");
  });
});
