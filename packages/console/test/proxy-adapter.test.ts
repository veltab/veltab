import { describe, expect, test } from "bun:test";
import { createHttpAdapter } from "../src/http-adapter";
import type { ProxyInfo } from "../src/adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const proxyRow: ProxyInfo = {
  id: "prx_1",
  displayName: "US residential",
  protocol: "socks5",
  host: "proxy.example.com",
  port: 1080,
  address: "proxy.example.com:1080",
  region: null,
  note: "",
  hasAuth: true,
  status: "unknown",
  latencyMs: null,
  lastCheckedAt: null,
  lastError: null,
  profiles: [],
  createTime: "2026-12-23T00:00:00Z",
  updateTime: "2026-12-23T00:00:00Z",
};

interface RecordedCall {
  url: string;
  method: string;
  body?: unknown;
}

function recordingAdapter(handler: (call: RecordedCall) => Response) {
  const calls: RecordedCall[] = [];
  const adapter = createHttpAdapter({
    capabilities: { proxies: true },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: RecordedCall = {
        url: String(input),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      calls.push(call);
      return handler(call);
    }) as typeof fetch,
  });
  return { adapter, calls };
}

describe("http adapter proxy library", () => {
  test("listProxies reads /v1/proxies and unwraps the collection", async () => {
    const { adapter, calls } = recordingAdapter(() => jsonResponse({ proxies: [proxyRow] }));
    const rows = await adapter.listProxies!();
    expect(rows).toEqual([proxyRow]);
    expect(calls[0]?.url).toBe("/v1/proxies");
    expect(calls[0]?.method).toBe("GET");
  });

  test("createProxy posts the input; testProxy and batchTestProxies hit the verbs", async () => {
    const { adapter, calls } = recordingAdapter((call) =>
      call.url.endsWith(":batchTest")
        ? jsonResponse({ results: [proxyRow] })
        : jsonResponse(proxyRow, 201),
    );
    await adapter.createProxy!({
      displayName: "US residential",
      protocol: "socks5",
      host: "proxy.example.com",
      port: 1080,
      username: "alice",
      password: "secret",
    });
    expect(calls[0]?.url).toBe("/v1/proxies");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toMatchObject({ username: "alice" });

    await adapter.testProxy!("prx_1");
    expect(calls[1]?.url).toBe("/v1/proxies/prx_1:test");
    expect(calls[1]?.method).toBe("POST");

    const results = await adapter.batchTestProxies!(["prx_1"]);
    expect(results).toEqual([proxyRow]);
    expect(calls[2]?.url).toBe("/v1/proxies:batchTest");
    expect(calls[2]?.body).toEqual({ ids: ["prx_1"] });

    await adapter.batchTestProxies!();
    expect(calls[3]?.body).toEqual({});
  });

  test("updateProxy patches, deleteProxy deletes, bind/unbind post profileId", async () => {
    const { adapter, calls } = recordingAdapter(() => jsonResponse(proxyRow));
    await adapter.updateProxy!("prx_1", { displayName: "Renamed" });
    expect(calls[0]?.url).toBe("/v1/proxies/prx_1");
    expect(calls[0]?.method).toBe("PATCH");
    expect(calls[0]?.body).toEqual({ displayName: "Renamed" });

    await adapter.deleteProxy!("prx_1");
    expect(calls[1]?.url).toBe("/v1/proxies/prx_1");
    expect(calls[1]?.method).toBe("DELETE");

    await adapter.bindProxy!("prx_1", "p1");
    expect(calls[2]?.url).toBe("/v1/proxies/prx_1:bind");
    expect(calls[2]?.body).toEqual({ profileId: "p1" });

    await adapter.unbindProxy!("prx_1", "p1");
    expect(calls[3]?.url).toBe("/v1/proxies/prx_1:unbind");
    expect(calls[3]?.body).toEqual({ profileId: "p1" });
  });

  test("create sends proxyId and normalizeProfile maps the binding", async () => {
    const { adapter, calls } = recordingAdapter((call) =>
      call.method === "POST"
        ? jsonResponse({ id: "p1" })
        : jsonResponse({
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
            createTime: "2026-12-23T00:00:00Z",
            proxyUri: "socks5://***@proxy.example.com:1080",
            proxyId: "prx_1",
          }),
    );
    await adapter.create({
      displayName: "Shop",
      timezone: "auto",
      language: "auto",
      proxyId: "prx_1",
      tags: [],
      startImmediately: false,
    });
    expect(calls[0]?.body).toMatchObject({ proxyId: "prx_1" });
    expect((calls[0]?.body as Record<string, unknown>)["proxyUri"]).toBeUndefined();

    const profile = await adapter.get("p1");
    expect(profile.proxyId).toBe("prx_1");
    expect(profile.hasProxy).toBe(true);
  });

  test("proxyCheckUri probes /v1/geo with the encoded URI and maps the geo", async () => {
    const { adapter, calls } = recordingAdapter(() =>
      jsonResponse({
        geo: {
          ip: "203.0.113.7",
          country: "United States",
          city: "New York",
          timezone: "America/New_York",
          lang: "en-US",
        },
      }),
    );
    const result = await adapter.proxyCheckUri!("socks5://alice:s3cret@proxy.example.com:1080");
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toBe(
      "/v1/geo?proxy=socks5%3A%2F%2Falice%3As3cret%40proxy.example.com%3A1080&force",
    );
    expect(result.ok).toBe(true);
    expect(result.geo?.timezone).toBe("America/New_York");
    expect(typeof result.latencyMs).toBe("number");
  });

  test("proxyCheckUri returns ok:false instead of throwing when the probe fails", async () => {
    const { adapter } = recordingAdapter(() =>
      jsonResponse({ error: { message: "geo detection failed" } }, 503),
    );
    const result = await adapter.proxyCheckUri!("socks5://dead.example.com:1080");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("geo detection failed");
  });
});
