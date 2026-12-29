import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBrowserGateway, mcpRoutes } from "../src/index";
import { DefaultBrowserService } from "@veltab/browser";
import { createFakeHost } from "@veltab/host";
import type {
  Channel,
  ClickTarget,
  PageDriver,
  PageElement,
  PageTab,
  TypeOptions,
  TypeTarget,
  WaitForQuery,
} from "@veltab/host";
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

/** A PageDriver that records every call and answers canned data. */
class FakePageDriver implements PageDriver {
  readonly calls: { method: string; args: unknown[] }[] = [];
  closed = false;

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }
  async navigate(url: string): Promise<void> {
    this.record("navigate", url);
  }
  async evaluate(expression: string): Promise<unknown> {
    this.record("evaluate", expression);
    return "eval-value";
  }
  async screenshot(): Promise<Uint8Array> {
    this.record("screenshot");
    return new Uint8Array([0xff, 0xd8, 0xff]);
  }
  async snapshot(): Promise<PageElement[]> {
    this.record("snapshot");
    return [{ ref: 1, tag: "button", type: "", text: "Go", x: 10, y: 20 }];
  }
  async click(target: ClickTarget): Promise<void> {
    this.record("click", target);
  }
  async type(
    target: TypeTarget,
    text: string,
    opts?: TypeOptions,
  ): Promise<void> {
    this.record("type", target, text, opts);
  }
  async scroll(dy: number): Promise<void> {
    this.record("scroll", dy);
  }
  async waitFor(query: WaitForQuery): Promise<void> {
    this.record("waitFor", query);
  }
  async pageText(maxChars?: number): Promise<string> {
    this.record("pageText", maxChars);
    return "some page text";
  }
  async listTabs(): Promise<PageTab[]> {
    this.record("listTabs");
    return [{ id: "tab-1", title: "One", url: "https://one.example" }];
  }
  async openTab(url: string): Promise<PageTab> {
    this.record("openTab", url);
    return { id: "tab-2", title: "", url };
  }
  async closeTab(id: string): Promise<void> {
    this.record("closeTab", id);
  }
  async activateTab(id: string): Promise<void> {
    this.record("activateTab", id);
  }
  close(): void {
    this.closed = true;
  }
}

function makeMcpApp(
  role = "admin",
  opts: { playwrightUrl?: boolean; pageDriver?: boolean; listProxies?: () => Promise<unknown> } = {},
) {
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
  /** Every driver the factory seam handed out, in order. */
  const drivers: {
    engine: "chromium" | "firefox";
    tabId: string;
    driver: FakePageDriver;
  }[] = [];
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
      ...(opts.listProxies ? { listProxies: opts.listProxies } : {}),
      ...(opts.pageDriver
        ? {
            pageDriver: async (
              engine: "chromium" | "firefox",
              _channel: Channel,
              tabId: string,
            ) => {
              const driver = new FakePageDriver();
              drivers.push({ engine, tabId, driver });
              return driver;
            },
          }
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
  return { rpc, service, drivers };
}

describe("MCP endpoint", () => {
  test("initialize + tools/list (26 tools)", async () => {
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
    expect(tools.length).toBe(26);
    expect(tools[0]!.name).toBe("veltab_list_profiles");
    expect(tools.map((tool) => tool.name)).toContain("veltab_list_proxies");
  });

  test("veltab_list_proxies returns the wired library; absent port answers supported:false", async () => {
    const wired = makeMcpApp("admin", {
      listProxies: async () => ({
        proxies: [{ id: "prx_1", exitIp: "203.0.113.5", exitCity: "Los Angeles" }],
      }),
    });
    const call = await wired.rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "veltab_list_proxies", arguments: {} },
    });
    const text = (call.body as { result: { content: { text: string }[] } }).result.content[0]!.text;
    expect(text).toContain("203.0.113.5");
    expect(text).toContain("Los Angeles");

    const bare = makeMcpApp();
    const unsupported = await bare.rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "veltab_list_proxies", arguments: {} },
    });
    const bareText = (unsupported.body as { result: { content: { text: string }[] } }).result
      .content[0]!.text;
    expect(bareText).toContain("\"supported\": false");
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

describe("MCP page tools ride PageDriver", () => {
  type Rpc = (body: unknown) => Promise<{ status: number; body: unknown }>;
  interface ToolResult {
    content: { text: string }[];
    isError?: boolean;
  }

  const callTool = async (
    rpc: Rpc,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> => {
    const response = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return (response.body as { result: ToolResult }).result;
  };

  const payload = (result: ToolResult): unknown =>
    JSON.parse(result.content[0]!.text);

  for (const engine of ["chromium", "firefox"] as const) {
    test(`every page tool rides the ${engine} driver`, async () => {
      const { rpc, drivers } = makeMcpApp("admin", { pageDriver: true });
      const created = await callTool(rpc, "veltab_create_profile", {
        name: `pg-${engine}`,
        timezone: "UTC",
        language: "en",
        ...(engine === "firefox" ? { engine } : {}),
      });
      const id = (payload(created) as { id: string }).id;
      await callTool(rpc, "veltab_start_profile", { id });

      const expectOk = async (
        name: string,
        args: Record<string, unknown>,
        expected: unknown,
      ) => {
        const result = await callTool(rpc, name, { id, ...args });
        expect(result.isError).toBeUndefined();
        expect(payload(result)).toEqual(expected);
      };

      await expectOk("veltab_navigate", { url: "https://example.com" }, { navigated: true });
      await expectOk("veltab_evaluate", { expression: "1 + 1" }, { value: "eval-value" });
      // The screenshot is the D1 regression case: firefox page
      // tools used to be refused outright ("no CDP endpoint").
      await expectOk("veltab_screenshot", {}, { jpeg_base64: "/9j/" });
      await expectOk("veltab_snapshot", {}, [
        { ref: 1, tag: "button", type: "", text: "Go", x: 10, y: 20 },
      ]);
      await expectOk("veltab_click", { ref: 1 }, { clicked: true });
      await expectOk("veltab_click", { selector: "#go" }, { clicked: true });
      await expectOk("veltab_click", { x: 5, y: 6 }, { clicked: true });
      await expectOk(
        "veltab_type",
        { ref: 1, text: "hello", submit: true },
        { typed: true },
      );
      await expectOk(
        "veltab_type",
        { selector: "#q", text: "hi", clear: false },
        { typed: true },
      );
      await expectOk("veltab_scroll", {}, { scrolled: true });
      await expectOk("veltab_scroll", { dy: 120 }, { scrolled: true });
      await expectOk("veltab_wait_for", { text: "Welcome" }, { found: true });
      await expectOk("veltab_tabs", { action: "list" }, [
        { id: "tab-1", title: "One", url: "https://one.example" },
      ]);
      await expectOk(
        "veltab_tabs",
        { action: "new", url: "https://two.example" },
        { id: "tab-2", title: "", url: "https://two.example" },
      );
      await expectOk("veltab_tabs", { action: "close", tab_id: "tab-2" }, { closed: true });
      await expectOk("veltab_tabs", { action: "activate", tab_id: "tab-1" }, { activated: true });
      await expectOk("veltab_page_text", {}, { text: "some page text" });

      // A targetless click is refused before any input flows.
      const badClick = await callTool(rpc, "veltab_click", { id });
      expect(badClick.isError).toBe(true);
      expect(badClick.content[0]!.text).toContain(
        "click needs ref, selector, or x/y",
      );

      // The factory seam saw this profile's engine every time,
      // and every driver was closed after its tool call.
      expect(drivers.length).toBeGreaterThan(0);
      for (const handed of drivers) {
        expect(handed.engine).toBe(engine);
        expect(handed.driver.closed).toBe(true);
      }
      const calls = drivers.flatMap((handed) => handed.driver.calls);
      const byMethod = (method: string) =>
        calls.filter((call) => call.method === method).map((call) => call.args);
      expect(byMethod("navigate")).toEqual([["https://example.com"]]);
      expect(byMethod("evaluate")).toEqual([["1 + 1"]]);
      expect(byMethod("screenshot")).toEqual([[]]);
      expect(byMethod("snapshot")).toEqual([[]]);
      expect(byMethod("click")).toEqual([
        [{ ref: 1 }],
        [{ selector: "#go" }],
        [{ x: 5, y: 6 }],
      ]);
      expect(byMethod("type")).toEqual([
        [{ ref: 1 }, "hello", { submit: true }],
        [{ selector: "#q" }, "hi", { clear: false, submit: false }],
      ]);
      expect(byMethod("scroll")).toEqual([[400], [120]]);
      expect(byMethod("waitFor")).toEqual([
        [{ text: "Welcome", selector: "", timeoutMs: 10_000 }],
      ]);
      expect(byMethod("listTabs")).toEqual([[]]);
      expect(byMethod("openTab")).toEqual([["https://two.example"]]);
      expect(byMethod("closeTab")).toEqual([["tab-2"]]);
      expect(byMethod("activateTab")).toEqual([["tab-1"]]);
      expect(byMethod("pageText")).toEqual([[10_000]]);
    });
  }

  test("no synthetic-dispatch script text remains in mcp.ts", async () => {
    const source = await Bun.file(
      new URL("../src/mcp.ts", import.meta.url),
    ).text();
    for (const banned of [
      "clickAtScript",
      "clickSelectorScript",
      "typeAtScript",
      "typeSelectorScript",
      "scrollScript",
      "dispatchEvent",
      "execCommand",
      "elementFromPoint",
      "scrollBy",
      "MouseEvent",
      "querySelector",
    ]) {
      expect(source).not.toContain(banned);
    }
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
