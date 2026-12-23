import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBrowserGateway, mcpRoutes } from "../src/index";
import { DefaultBrowserService } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import type { ProfileRepo, GeoProbe, Clock } from "@veltab/browser";

class MemRepo implements ProfileRepo {
  readonly records = new Map<string, import("@veltab/browser").ProfileRecord>();
  async add(profile: import("@veltab/browser").ProfileRecord) { this.records.set(profile.id, profile); }
  async get(id: string) { return this.records.get(id) ?? null; }
  async list() { return [...this.records.values()]; }
  async update(profile: import("@veltab/browser").ProfileRecord) { this.records.set(profile.id, profile); }
  async remove(id: string) { this.records.delete(id); }
  async byName(name: string) {
    return [...this.records.values()].find((r) => r.displayName === name) ?? null;
  }
}

const fakeGeo: GeoProbe = {
  async detect() { return { ip: "203.0.113.9" }; },
  async assertProxyAllowed() {},
};

function makeClock(): Clock {
  let n = 0;
  return {
    now: () => Date.now(),
    iso: () => new Date().toISOString(),
    randomId: () => `id${++n}`,
    randomToken: (bytes: number) => "t".repeat(bytes),
  };
}

function makeMcpApp(role = "admin", opts: { playwrightUrl?: boolean } = {}) {
  const host = createFakeHost();
  const service = new DefaultBrowserService({
    host,
    repo: new MemRepo(),
    geo: fakeGeo,
    audit: { async record() {}, async recent() { return []; } },
    clock: makeClock(),
    defaultEngine: "chromium",
    defaultIdleStopMinutes: 30,
  });
  const app = new Hono();
  app.route(
    "/",
    mcpRoutes({
      service,
      host,
      baseUrl: "https://veltab.local",
      identify: async () => ({ role, actor: "admin", canOperate: role !== "viewer" }),
      takeoverUrl: async (record, mode) => `https://veltab.local/takeover/${record.id}?mode=${mode}`,
      ...(opts.playwrightUrl
        ? { playwrightUrl: async (id: string) => `ws://veltab.local/playwright/${id}` }
        : {}),
    }),
  );
  const rpc = async (body: unknown) => {
    const response = await app.fetch(
      new Request("http://local/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json() };
  };
  return { rpc, service };
}

describe("MCP endpoint", () => {
  test("initialize + tools/list (25 tools)", async () => {
    const { rpc } = makeMcpApp();
    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(init.status).toBe(200);
    const listing = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (listing.body as { result: { tools: { name: string }[] } }).result.tools;
    expect(tools.length).toBe(25);
    expect(tools[0]!.name).toBe("veltab_list_profiles");
  });

  test("create + list + stop via tools/call", async () => {
    const { rpc } = makeMcpApp();
    const created = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "veltab_create_profile",
        arguments: { name: "mcp-1", timezone: "UTC", language: "en" },
      },
    });
    const payload = (created.body as { result: { content: { text: string }[] } }).result.content[0]!.text;
    expect(payload).toContain("mcp-1");
    const listed = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "veltab_list_profiles", arguments: {} },
    });
    const listText = (listed.body as { result: { content: { text: string }[] } }).result.content[0]!.text;
    expect(listText).toContain("mcp-1");
  });

  test("unknown tool reports an error result", async () => {
    const { rpc } = makeMcpApp();
    const call = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "veltab_nope", arguments: {} },
    });
    const text = (call.body as { result: { content: { text: string }[]; isError?: boolean } }).result;
    expect(text.isError).toBe(true);
    expect(text.content[0]!.text).toContain("unknown tool");
  });

  test("non-admin principals are refused", async () => {
    const { rpc } = makeMcpApp("viewer");
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(response.status).toBe(403);
  });
});

describe("veltab_playwright_url", () => {
  const call = async (
    rpc: (body: unknown) => Promise<{ status: number; body: unknown }>,
    name: string,
    args: Record<string, unknown>,
  ) => {
    const response = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return (
      response.body as { result: { content: { text: string }[]; isError?: boolean } }
    ).result;
  };

  const createWithEngine = async (
    rpc: (body: unknown) => Promise<{ status: number; body: unknown }>,
    name: string,
    engine?: string,
  ): Promise<string> => {
    const created = await call(rpc, "veltab_create_profile", {
      name,
      timezone: "UTC",
      language: "en",
      ...(engine ? { engine } : {}),
    });
    return (JSON.parse(created.content[0]!.text) as { id: string }).id;
  };

  test("firefox profile returns the edition endpoint + usage note", async () => {
    const { rpc } = makeMcpApp("admin", { playwrightUrl: true });
    const id = await createWithEngine(rpc, "pw-ff", "firefox");
    const result = await call(rpc, "veltab_playwright_url", { id });
    expect(result.isError).toBeUndefined();
    const payload = JSON.parse(result.content[0]!.text) as { url: string; note: string };
    expect(payload.url).toBe(`ws://veltab.local/playwright/${id}`);
    expect(payload.note).toContain("One client at a time");
    expect(payload.note).toContain("Patched Playwright (< 1.63) only");
  });

  test("chromium profile is pointed at the CDP endpoint instead", async () => {
    const { rpc } = makeMcpApp("admin", { playwrightUrl: true });
    const id = await createWithEngine(rpc, "pw-cr");
    const result = await call(rpc, "veltab_playwright_url", { id });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("does not run the firefox engine");
    expect(result.content[0]!.text).toContain("veltab_cdp_url");
  });

  test("without an edition endpoint the answer is not 'cloud-only'", async () => {
    const { rpc } = makeMcpApp();
    const id = await createWithEngine(rpc, "pw-none", "firefox");
    const result = await call(rpc, "veltab_playwright_url", { id });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("does not serve a Playwright endpoint");
    expect(result.content[0]!.text).not.toContain("cloud-only");
  });
});

describe("gateway mounts MCP", () => {
  test("createBrowserGateway keeps serving /v1 alongside", async () => {
    const host = createFakeHost();
    const service = new DefaultBrowserService({
      host,
      repo: new MemRepo(),
      geo: fakeGeo,
      audit: { async record() {}, async recent() { return []; } },
      clock: makeClock(),
      defaultEngine: "chromium",
      defaultIdleStopMinutes: 30,
    });
    const app = createBrowserGateway({
      service,
      identify: async () => ({ role: "admin", actor: "admin", canOperate: true }),
      toResource: (record) => ({
        id: record.id,
        displayName: record.displayName,
        fingerprintSeed: record.seed,
        timezone: record.timezone,
        language: record.language,
        tags: record.tags,
        platform: record.platform,
        cameraPassthrough: record.cameraPassthrough,
        engine: "chromium",
        state: "stopped",
        controller: "idle",
        createTime: record.createdAt,
      }),
      takeoverUrl: async (_record, mode) => `https://local/t?mode=${mode}`,
      screenshot: async () => null,
      selfcheck: async () => [],
      proxyCheck: async () => ({ ok: true }),
      platformDefaultEngine: async () => "chromium",
    });
    const health = await app.fetch(new Request("http://local/v1/health"));
    expect(health.status).toBe(200);
  });
});
