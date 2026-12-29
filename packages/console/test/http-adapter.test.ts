import { describe, expect, test } from "bun:test";
import type { ConsoleEvent } from "../src/browser-shared";
import { createHttpAdapter } from "../src/http-adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const baseResource = {
  id: "p1",
  displayName: "Shop",
  fingerprintSeed: 7,
  timezone: "UTC",
  language: "en-US",
  platform: "linux",
  tags: [],
  cameraPassthrough: false,
  engine: "chromium",
  state: "stopped",
  controller: "idle",
  createTime: "2026-12-22T00:00:00Z",
};

describe("http adapter node fields", () => {
  test("normalizeProfile maps hostKind and passes node/failover fields", async () => {
    const adapter = createHttpAdapter({
      capabilities: { nodes: true },
      fetch: async () =>
        jsonResponse({
          ...baseResource,
          hostKind: "node",
          nodeId: "n1",
          nodeName: "Mac mini",
          nodeStatus: "suspect",
          failover: {
            nodeId: "n1",
            nodeName: "Mac mini",
            at: "2026-12-22T01:00:00Z",
            dataAsOf: "2026-12-22T00:50:00Z",
          },
        }),
    });
    const profile = await adapter.get("p1");
    expect(profile.hostKind).toBe("node");
    expect(profile.nodeId).toBe("n1");
    expect(profile.nodeName).toBe("Mac mini");
    expect(profile.nodeStatus).toBe("suspect");
    expect(profile.failover).toEqual({
      nodeId: "n1",
      nodeName: "Mac mini",
      at: "2026-12-22T01:00:00Z",
      dataAsOf: "2026-12-22T00:50:00Z",
    });
  });

  test("normalizeProfile passes stopReason through and defaults it to null", async () => {
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async (input) => {
        if (String(input).startsWith("/v1/profiles/p1")) {
          return jsonResponse({
            ...baseResource,
            stopReason: "active_hours_limit",
          });
        }
        return jsonResponse({ profiles: [baseResource] });
      },
    });
    expect((await adapter.get("p1")).stopReason).toBe("active_hours_limit");
    expect((await adapter.list()).profiles[0]?.stopReason).toBeNull();
  });

  test("normalizeProfile passes the locale auto flags through", async () => {
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async (input) => {
        if (String(input).startsWith("/v1/profiles/p1")) {
          return jsonResponse({
            ...baseResource,
            timezoneAuto: true,
            languageAuto: false,
          });
        }
        return jsonResponse({ profiles: [baseResource] });
      },
    });
    const profile = await adapter.get("p1");
    expect(profile.timezoneAuto).toBe(true);
    expect(profile.languageAuto).toBe(false);
    // Servers that do not serve the flags read as pinned.
    expect((await adapter.list()).profiles[0]?.timezoneAuto).toBe(false);
    expect((await adapter.list()).profiles[0]?.languageAuto).toBe(false);
  });

  test("normalizeProfile maps containers and missing hostKind to cloud", async () => {
    const adapter = createHttpAdapter({
      capabilities: { nodes: true },
      fetch: async (input) => {
        if (String(input).startsWith("/v1/profiles/p1")) {
          return jsonResponse({ ...baseResource, hostKind: "containers" });
        }
        return jsonResponse({ profiles: [baseResource] });
      },
    });
    expect((await adapter.get("p1")).hostKind).toBe("cloud");
    expect((await adapter.list()).profiles[0]?.hostKind).toBe("cloud");
  });

  test("create sends placement only when set", async () => {
    const bodies: Record<string, unknown>[] = [];
    const adapter = createHttpAdapter({
      capabilities: { nodes: true },
      fetch: async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse({});
      },
    });
    const base = {
      displayName: "Shop",
      timezone: "auto",
      language: "auto",
      tags: [],
      startImmediately: false,
    };
    await adapter.create({ ...base, placement: "node:n1" });
    await adapter.create(base);
    expect(bodies[0]?.placement).toBe("node:n1");
    expect("placement" in (bodies[1] ?? {})).toBe(false);
  });

  test("listPlaceableNodes maps wire node rows", async () => {
    const adapter = createHttpAdapter({
      capabilities: { nodes: true },
      fetch: async () =>
        jsonResponse({
          nodes: [
            {
              name: "nodes/n1",
              id: "n1",
              displayName: "Mac mini",
              state: "ONLINE",
              accessMode: "OPEN",
              capacityMax: 4,
              runningCount: 1,
              engines: [
                { id: "chromium", available: true },
                { id: "firefox", available: false },
              ],
              lastSeenAt: "2026-12-22T00:00:00Z",
            },
          ],
        }),
    });
    await expect(adapter.listPlaceableNodes?.()).resolves.toEqual([
      {
        id: "n1",
        name: "Mac mini",
        status: "online",
        engines: [
          { id: "chromium", available: true },
          { id: "firefox", available: false },
        ],
        capacityMax: 4,
        runningCount: 1,
      },
    ]);
  });

  test("listPlaceableNodes returns [] on error", async () => {
    const adapter = createHttpAdapter({
      capabilities: { nodes: true },
      fetch: async () => jsonResponse({ error: { message: "nope" } }, 404),
    });
    await expect(adapter.listPlaceableNodes?.()).resolves.toEqual([]);
  });
});

describe("http adapter list convergence", () => {
  const listBody = {
    profiles: [baseResource],
    totalSize: 1,
    version: "1:100",
  };

  test("concurrent identical full lists share one request; the result is reused within the TTL", async () => {
    let calls = 0;
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async () => {
        calls += 1;
        return jsonResponse(listBody);
      },
    });
    const [a, b] = await Promise.all([
      adapter.list({ pageSize: 200 }),
      adapter.list({ pageSize: 200 }),
    ]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    const c = await adapter.list({ pageSize: 200 });
    expect(calls).toBe(1);
    expect(c.profiles).toHaveLength(1);
    // Different parameters are a different request.
    await adapter.list({ pageSize: 50 });
    expect(calls).toBe(2);
  });

  test("a mutation invalidates the cached list", async () => {
    let listCalls = 0;
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async (input) => {
        if (String(input).includes(":start")) return jsonResponse({});
        listCalls += 1;
        return jsonResponse(listBody);
      },
    });
    await adapter.list({ pageSize: 200 });
    await adapter.list({ pageSize: 200 });
    expect(listCalls).toBe(1);
    await adapter.start("p1");
    await adapter.list({ pageSize: 200 });
    expect(listCalls).toBe(2);
  });

  test("conditional calls never serve notModified from the result cache", async () => {
    const urls: string[] = [];
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async (input) => {
        const url = String(input);
        urls.push(url);
        if (url.includes("known_version=")) {
          return jsonResponse({
            profiles: [],
            notModified: true,
            version: "1:100",
          });
        }
        return jsonResponse(listBody);
      },
    });
    // Populate the cache with a full result at version 1:100.
    await adapter.list({ pageSize: 200 });
    const conditional = await adapter.list({
      pageSize: 200,
      knownVersion: "1:100",
    });
    expect(conditional.notModified).toBe(true);
    // The conditional still asked the server despite the fresh
    // cache entry carrying the same version.
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("known_version=1%3A100");
  });

  test("identical in-flight conditionals share one request", async () => {
    let calls = 0;
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async () => {
        calls += 1;
        return jsonResponse({
          profiles: [],
          notModified: true,
          version: "1:100",
        });
      },
    });
    const [a, b] = await Promise.all([
      adapter.list({ pageSize: 200, knownVersion: "1:100" }),
      adapter.list({ pageSize: 200, knownVersion: "1:100" }),
    ]);
    expect(calls).toBe(1);
    expect(a.notModified).toBe(true);
    expect(b.notModified).toBe(true);
  });

  test("a conditional that returns data refreshes the cached full result", async () => {
    let calls = 0;
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async (input) => {
        calls += 1;
        if (String(input).includes("known_version=")) {
          return jsonResponse({
            profiles: [{ ...baseResource, id: "p2" }],
            totalSize: 1,
            version: "1:200",
          });
        }
        return jsonResponse(listBody);
      },
    });
    await adapter.list({ pageSize: 200, knownVersion: "1:100" });
    const after = await adapter.list({ pageSize: 200 });
    expect(calls).toBe(1);
    expect(after.profiles[0]?.id).toBe("p2");
    expect(after.version).toBe("1:200");
  });
});

describe("http adapter node events", () => {
  test("forwards mapped node.failover and node.status wire events", () => {
    const previousWindow = (globalThis as unknown as { window?: unknown })
      .window;
    (globalThis as unknown as { window?: unknown }).window = {
      location: { href: "https://console.example/" },
    };
    class FakeSocket {
      static instances: FakeSocket[] = [];
      onmessage: ((event: { data: string }) => void) | null = null;
      closed = false;
      constructor(readonly url: string) {
        FakeSocket.instances.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    try {
      const adapter = createHttpAdapter({
        capabilities: { nodes: true },
        WebSocket: FakeSocket as unknown as typeof WebSocket,
      });
      const events: ConsoleEvent[] = [];
      const unsubscribe = adapter.subscribeEvents!((event) => events.push(event));
      const socket = FakeSocket.instances[0]!;
      socket.onmessage?.({
        data: JSON.stringify({
          type: "node.failover",
          payload: {
            nodeId: "n1",
            nodeName: "Mac mini",
            startedProfileIds: ["p1", "p2"],
            dataAsOf: Date.parse("2026-12-22T00:50:00Z"),
          },
        }),
      });
      socket.onmessage?.({
        data: JSON.stringify({
          type: "node.status",
          payload: { nodeId: "n1", status: "OFFLINE" },
        }),
      });
      expect(events).toEqual([
        {
          type: "node-failover",
          nodeId: "n1",
          nodeName: "Mac mini",
          profileIds: ["p1", "p2"],
          dataAsOf: "2026-12-22T00:50:00.000Z",
        },
        { type: "node-status", nodeId: "n1", status: "OFFLINE" },
      ]);
      unsubscribe();
      expect(socket.closed).toBe(true);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = previousWindow;
    }
  });

  test("forwards a well-formed profile-changed invalidation, drops malformed ones", () => {
    const previousWindow = (globalThis as unknown as { window?: unknown })
      .window;
    (globalThis as unknown as { window?: unknown }).window = {
      location: { href: "https://console.example/" },
    };
    class FakeSocket {
      static instances: FakeSocket[] = [];
      onmessage: ((event: { data: string }) => void) | null = null;
      closed = false;
      constructor(readonly url: string) {
        FakeSocket.instances.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    try {
      const adapter = createHttpAdapter({
        capabilities: {},
        WebSocket: FakeSocket as unknown as typeof WebSocket,
      });
      const events: ConsoleEvent[] = [];
      const unsubscribe = adapter.subscribeEvents!((event) => events.push(event));
      const socket = FakeSocket.instances[0]!;
      socket.onmessage?.({
        data: JSON.stringify({
          type: "profile-changed",
          profileId: "prf_9",
        }),
      });
      // No id, wrong id type: not forwarded (consumers refetch on
      // this event; a malformed one must not trigger reloads).
      socket.onmessage?.({ data: JSON.stringify({ type: "profile-changed" }) });
      socket.onmessage?.({
        data: JSON.stringify({ type: "profile-changed", profileId: 42 }),
      });
      expect(events).toEqual([
        { type: "profile-changed", profileId: "prf_9" },
      ]);
      unsubscribe();
      expect(socket.closed).toBe(true);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = previousWindow;
    }
  });
});

describe("http adapter stream events", () => {
  test("recordStreamEvent posts the event to the profile's stream-events route", async () => {
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    const adapter = createHttpAdapter({
      capabilities: {},
      fetch: async (input, init) => {
        calls.push({
          url: String(input),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return jsonResponse({ ok: true });
      },
    });
    await adapter.recordStreamEvent!("p1", {
      kind: "streamDisconnect",
      status: "error",
      detail: { reason: "Connection closed", code: 1006, secondsConnected: 813 },
    });
    expect(calls).toEqual([
      {
        url: "/v1/profiles/p1/stream-events",
        method: "POST",
        body: {
          kind: "streamDisconnect",
          status: "error",
          detail: { reason: "Connection closed", code: 1006, secondsConnected: 813 },
        },
      },
    ]);
  });
});
