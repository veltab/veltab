import { describe, expect, test } from "bun:test";
import { BridgeClient } from "../src/bridge";
import { CdpSession, type CdpPage } from "../src/cdp";
import {
  BridgePageDriver,
  CdpPageDriver,
  PAGE_WALKER_SCRIPT,
  bridgePageDriver,
  cdpPageDriver,
  type PageDriver,
  type PageElement,
} from "../src/page-driver";
import type { Channel, WsLike } from "../src/ports";

// ------------------------------------------------------------
// Mock CDP transport: a WsLike that records every call and
// answers from a scripted page (walker elements, one selector
// rect, page text, wait-for hit sequence).

interface CdpCall {
  method: string;
  params: Record<string, unknown>;
}

interface FakePageOptions {
  elements?: PageElement[];
  rect?: { x: number; y: number } | null;
  text?: string;
  waitHits?: boolean[];
  navigateError?: string;
  evaluateValue?: unknown;
  evaluateException?: string;
}

class FakeWs implements WsLike {
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly calls: CdpCall[] = [];
  closed = false;

  constructor(private readonly page: FakePageOptions) {}

  send(data: string | Uint8Array): void {
    const msg = JSON.parse(String(data)) as {
      id: number;
      method: string;
      params?: Record<string, unknown>;
    };
    const call: CdpCall = { method: msg.method, params: msg.params ?? {} };
    this.calls.push(call);
    const result = this.respond(call);
    this.onmessage?.({ data: JSON.stringify({ id: msg.id, result }) });
  }

  close(): void {
    this.closed = true;
  }

  private respond(call: CdpCall): unknown {
    const page = this.page;
    switch (call.method) {
      case "Runtime.evaluate": {
        const expression = String(call.params["expression"] ?? "");
        if (page.evaluateException && expression === "boom()") {
          return {
            result: {},
            exceptionDetails: {
              exception: { description: page.evaluateException },
            },
          };
        }
        if (expression.includes("getClientRects")) {
          return { result: { value: page.elements ?? [] } };
        }
        if (expression.includes("getBoundingClientRect")) {
          return { result: { value: page.rect ?? null } };
        }
        if (expression.includes("innerText.includes")) {
          const hits = page.waitHits ?? [true];
          return { result: { value: hits.length > 1 ? hits.shift() : hits[0] } };
        }
        if (expression.includes("innerText.slice")) {
          return { result: { value: page.text ?? "" } };
        }
        if (expression.includes("window.innerWidth")) {
          return { result: { value: { w: 1280, h: 800 } } };
        }
        return { result: { value: page.evaluateValue } };
      }
      case "Page.navigate":
        return page.navigateError ? { errorText: page.navigateError } : {};
      case "Page.captureScreenshot":
        return { data: btoa("fake-jpeg") };
      default:
        return {};
    }
  }
}

function fakeChannel(ws: FakeWs, pages: CdpPage[]): Channel & { fetched: string[]; dialed: string[] } {
  const fetched: string[] = [];
  const dialed: string[] = [];
  return {
    fetched,
    dialed,
    fetch: async (request: Request) => {
      fetched.push(request.url);
      if (request.url.includes("/json/list")) return Response.json(pages);
      if (request.url.includes("/json/new")) {
        return Response.json({
          id: "tab-new",
          title: "New",
          url: "https://example.com/",
          type: "page",
          webSocketDebuggerUrl: "ws://cdp/tab-new",
        } satisfies CdpPage);
      }
      if (request.url.includes("/json/close")) return new Response("ok");
      throw new Error(`unexpected fetch ${request.url}`);
    },
    socket: async () => {
      throw new Error("no socket in tests");
    },
    webSocket: async (path: string) => {
      dialed.push(path);
      return ws;
    },
  };
}

const PAGES: CdpPage[] = [
  {
    id: "tab-1",
    title: "One",
    url: "https://one.example/",
    type: "page",
    webSocketDebuggerUrl: "ws://cdp/tab-1",
  },
  {
    id: "tab-2",
    title: "Two",
    url: "https://two.example/",
    type: "page",
    webSocketDebuggerUrl: "ws://cdp/tab-2",
  },
];

function makeDriver(page: FakePageOptions = {}) {
  const ws = new FakeWs(page);
  const channel = fakeChannel(ws, PAGES);
  const driver = new CdpPageDriver(new CdpSession(ws, () => undefined), channel);
  return { driver, ws, channel };
}

function inputCalls(ws: FakeWs): CdpCall[] {
  return ws.calls.filter((call) => call.method.startsWith("Input."));
}

function evaluateExpressions(ws: FakeWs): string[] {
  return ws.calls
    .filter((call) => call.method === "Runtime.evaluate")
    .map((call) => String(call.params["expression"] ?? ""));
}

const ELEMENTS: PageElement[] = [
  { ref: 1, tag: "input", type: "email", text: "", x: 50, y: 60 },
  { ref: 2, tag: "button", type: "submit", text: "Next", x: 100, y: 200 },
];

describe("PageDriver contract", () => {
  test("CdpPageDriver exposes the full interface surface", () => {
    const { driver } = makeDriver();
    const surface: PageDriver = driver;
    for (const method of [
      "navigate", "evaluate", "screenshot", "snapshot", "click",
      "type", "scroll", "waitFor", "pageText", "listTabs",
      "openTab", "closeTab", "activateTab", "close",
    ] as const) {
      expect(typeof surface[method]).toBe("function");
    }
  });
});

describe("trusted input", () => {
  test("click by coordinates is move/press/release via Input only", async () => {
    const { driver, ws } = makeDriver();
    await driver.click({ x: 10, y: 20 });
    expect(ws.calls.map((call) => call.method)).toEqual([
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
    ]);
    expect(ws.calls.map((call) => call.params["type"])).toEqual([
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
    ]);
    expect(ws.calls[1]!.params).toMatchObject({
      x: 10, y: 20, button: "left", clickCount: 1,
    });
    expect(evaluateExpressions(ws)).toEqual([]);
  });

  test("click by ref resolves the point from the snapshot walker", async () => {
    const { driver, ws } = makeDriver({ elements: ELEMENTS });
    await driver.click({ ref: 2 });
    expect(evaluateExpressions(ws)).toEqual([PAGE_WALKER_SCRIPT]);
    const input = inputCalls(ws);
    expect(input.length).toBe(3);
    expect(input[1]!.params).toMatchObject({ x: 100, y: 200 });
  });

  test("click by unknown ref rejects and dispatches nothing", async () => {
    const { driver, ws } = makeDriver({ elements: ELEMENTS });
    await expect(driver.click({ ref: 9 })).rejects.toThrow(
      "ref 9 not found; run snapshot first",
    );
    expect(inputCalls(ws)).toEqual([]);
  });

  test("click by selector resolves the center, never el.click()", async () => {
    const { driver, ws } = makeDriver({ rect: { x: 30, y: 40 } });
    await driver.click({ selector: "#next" });
    const expressions = evaluateExpressions(ws);
    expect(expressions.length).toBe(1);
    expect(expressions[0]).toContain('querySelector("#next")');
    expect(inputCalls(ws)[1]!.params).toMatchObject({ x: 30, y: 40 });
  });

  test("click by missing selector rejects and dispatches nothing", async () => {
    const { driver, ws } = makeDriver({ rect: null });
    await expect(driver.click({ selector: "#gone" })).rejects.toThrow(
      "selector not found",
    );
    expect(inputCalls(ws)).toEqual([]);
  });

  test("type by ref clicks to focus, replaces, then insertText", async () => {
    const { driver, ws } = makeDriver({ elements: ELEMENTS });
    await driver.type({ ref: 1 }, "hello@example.com");
    const methods = ws.calls.map((call) =>
      call.method === "Input.dispatchKeyEvent"
        ? `key:${String(call.params["key"])}:${String(call.params["type"])}`
        : call.method === "Input.dispatchMouseEvent"
          ? `mouse:${String(call.params["type"])}`
          : call.method,
    );
    expect(methods).toEqual([
      "Runtime.evaluate", // walker, to resolve the ref
      "mouse:mouseMoved",
      "mouse:mousePressed",
      "mouse:mouseReleased",
      "key:a:keyDown",
      "key:a:keyUp",
      "key:Backspace:keyDown",
      "key:Backspace:keyUp",
      "Input.insertText",
    ]);
    const ctrlA = ws.calls.find(
      (call) => call.method === "Input.dispatchKeyEvent" && call.params["key"] === "a",
    );
    expect(ctrlA!.params).toMatchObject({ modifiers: 2, code: "KeyA" });
    const insert = ws.calls.find((call) => call.method === "Input.insertText");
    expect(insert!.params).toEqual({ text: "hello@example.com" });
    // Focus landed on the element center from the walker.
    expect(inputCalls(ws)[1]!.params).toMatchObject({ x: 50, y: 60 });
  });

  test("type by selector honors clear:false and submits with Enter", async () => {
    const { driver, ws } = makeDriver({ rect: { x: 30, y: 40 } });
    await driver.type({ selector: "#q" }, "abc", { clear: false, submit: true });
    const keys = ws.calls
      .filter((call) => call.method === "Input.dispatchKeyEvent")
      .map((call) => `${String(call.params["key"])}:${String(call.params["type"])}`);
    expect(keys).toEqual(["Enter:keyDown", "Enter:keyUp"]);
    const enter = ws.calls.find(
      (call) => call.method === "Input.dispatchKeyEvent",
    );
    expect(enter!.params).toMatchObject({
      code: "Enter", windowsVirtualKeyCode: 13,
    });
    const insert = ws.calls.find((call) => call.method === "Input.insertText");
    expect(insert!.params).toEqual({ text: "abc" });
  });

  test("type by selector clears by default", async () => {
    const { driver, ws } = makeDriver({ rect: { x: 30, y: 40 } });
    await driver.type({ selector: "#q" }, "abc");
    const keys = ws.calls
      .filter((call) => call.method === "Input.dispatchKeyEvent")
      .map((call) => String(call.params["key"]));
    expect(keys).toEqual(["a", "a", "Backspace", "Backspace"]);
  });

  test("type by missing selector rejects as element not found", async () => {
    const { driver, ws } = makeDriver({ rect: null });
    await expect(driver.type({ selector: "#gone" }, "x")).rejects.toThrow(
      "element not found",
    );
    expect(inputCalls(ws)).toEqual([]);
  });

  test("scroll is a wheel event at the viewport center", async () => {
    const { driver, ws } = makeDriver();
    await driver.scroll(400);
    const wheel = inputCalls(ws);
    expect(wheel.length).toBe(1);
    expect(wheel[0]!.params).toEqual({
      type: "mouseWheel", x: 640, y: 400, deltaX: 0, deltaY: 400,
    });
  });

  test("no input path ever evaluates a synthetic-dispatch script", async () => {
    const { driver, ws } = makeDriver({
      elements: ELEMENTS,
      rect: { x: 30, y: 40 },
    });
    await driver.click({ x: 1, y: 2 });
    await driver.click({ ref: 2 });
    await driver.click({ selector: "#next" });
    await driver.type({ ref: 1 }, "a");
    await driver.type({ selector: "#q" }, "b", { submit: true });
    await driver.scroll(-120);
    const synthetic = /dispatchEvent|MouseEvent|execCommand|\.click\(\)|\.value\s*=|window\.scrollBy/;
    for (const expression of evaluateExpressions(ws)) {
      expect(expression).not.toMatch(synthetic);
    }
  });
});

describe("page operations keep their current behavior", () => {
  test("navigate delegates to Page.navigate", async () => {
    const { driver, ws } = makeDriver();
    await driver.navigate("https://example.com/");
    expect(ws.calls).toEqual([
      { method: "Page.navigate", params: { url: "https://example.com/" } },
    ]);
  });

  test("navigate surfaces the CDP errorText", async () => {
    const { driver } = makeDriver({ navigateError: "net::ERR_NAME_NOT_RESOLVED" });
    await expect(driver.navigate("https://gone.example/")).rejects.toThrow(
      "page navigate: net::ERR_NAME_NOT_RESOLVED",
    );
  });

  test("evaluate returns values and throws page exceptions", async () => {
    const { driver } = makeDriver({
      evaluateValue: 42,
      evaluateException: "ReferenceError: x is not defined",
    });
    expect(await driver.evaluate("6 * 7")).toBe(42);
    await expect(driver.evaluate("boom()")).rejects.toThrow(
      "ReferenceError: x is not defined",
    );
  });

  test("screenshot returns the decoded capture bytes", async () => {
    const { driver } = makeDriver();
    const bytes = await driver.screenshot();
    expect(new TextDecoder().decode(bytes)).toBe("fake-jpeg");
  });

  test("snapshot returns the walker elements verbatim", async () => {
    const { driver } = makeDriver({ elements: ELEMENTS });
    expect(await driver.snapshot()).toEqual(ELEMENTS);
  });

  test("pageText reads innerText truncated to maxChars", async () => {
    const { driver, ws } = makeDriver({ text: "page body text" });
    expect(await driver.pageText(500)).toBe("page body text");
    expect(evaluateExpressions(ws)[0]).toContain("innerText.slice(0, 500)");
  });

  test("waitFor resolves once the text appears", async () => {
    const { driver } = makeDriver({ waitHits: [false, true] });
    await driver.waitFor({ text: "Welcome", timeoutMs: 5_000 });
  });

  test("waitFor rejects on timeout", async () => {
    const { driver } = makeDriver({ waitHits: [false] });
    await expect(
      driver.waitFor({ selector: "#never", timeoutMs: 0 }),
    ).rejects.toThrow("wait_for timeout");
  });
});

describe("tabs ride the channel /json endpoints", () => {
  test("the factory dials the first page target", async () => {
    const ws = new FakeWs({});
    const channel = fakeChannel(ws, PAGES);
    const driver = await cdpPageDriver(channel);
    expect(driver).toBeInstanceOf(CdpPageDriver);
    expect(channel.dialed).toEqual(["/devtools/page/tab-1"]);
  });

  test("list / open / close / activate", async () => {
    const { driver, channel } = makeDriver();
    expect(await driver.listTabs()).toEqual([
      { id: "tab-1", title: "One", url: "https://one.example/" },
      { id: "tab-2", title: "Two", url: "https://two.example/" },
    ]);
    expect(await driver.openTab("https://example.com/")).toEqual({
      id: "tab-new", title: "New", url: "https://example.com/",
    });
    await driver.closeTab("tab-2");
    expect(channel.fetched.some((url) => url.includes("/json/close/tab-2"))).toBe(true);
    await driver.activateTab("tab-2");
    expect(channel.dialed).toEqual(["/devtools/page/tab-2"]);
  });
});

// ------------------------------------------------------------
// Fake bridge transport: a Channel that records every /op call
// and answers from a scripted bridge page (walker elements, one
// selector rect, page text, wait-for outcome, a tab list), in
// the bridge's {value} | {error} envelope.

interface BridgeCall {
  op: string;
  args: Record<string, unknown>;
}

interface FakeBridgeOptions {
  elements?: PageElement[];
  rect?: { x: number; y: number } | null;
  text?: string;
  waitFound?: boolean;
  navigateError?: string;
  evaluateValue?: unknown;
}

interface FakeBridgeTab {
  tab_id: string;
  title: string;
  url: string;
}

function fakeBridgeChannel(page: FakeBridgeOptions) {
  const calls: BridgeCall[] = [];
  const fetched: string[] = [];
  const tabs: FakeBridgeTab[] = [
    { tab_id: "tab-1", title: "One", url: "https://one.example/" },
    { tab_id: "tab-2", title: "Two", url: "https://two.example/" },
  ];
  let tabSeq = 2;

  const respond = (call: BridgeCall): Response => {
    const ok = (value: unknown) => Response.json({ value });
    switch (call.op) {
      case "navigate":
        return page.navigateError
          ? Response.json({ error: page.navigateError }, { status: 502 })
          : ok({ ok: true, url: call.args["url"], title: "T" });
      case "evaluate": {
        const expression = String(call.args["expression"] ?? "");
        if (expression.includes("getClientRects")) {
          return ok({ result: page.elements ?? [] });
        }
        if (expression.includes("getBoundingClientRect")) {
          return ok({ result: page.rect ?? null });
        }
        if (expression.includes("window.innerWidth")) {
          return ok({ result: { w: 1280, h: 800 } });
        }
        return ok({ result: page.evaluateValue });
      }
      case "screenshot":
        return ok({
          imageBase64: btoa("fake-jpeg"),
          mimeType: "image/jpeg",
        });
      case "page_text":
        return ok(page.text ?? "");
      case "wait_for": {
        const found = page.waitFound ?? true;
        return ok({ ok: found, found });
      }
      case "input":
        return ok({ ok: true });
      case "tabs": {
        const action = String(call.args["action"] ?? "list");
        if (action === "new") {
          tabs.push({
            tab_id: `tab-${++tabSeq}`,
            title: "New",
            url: String(call.args["url"] ?? "about:blank"),
          });
        }
        if (action === "close") {
          const index = tabs.findIndex(
            (tab) => tab.tab_id === call.args["tab_id"],
          );
          if (index >= 0) tabs.splice(index, 1);
        }
        return ok({ tabs: [...tabs] });
      }
      default:
        return Response.json(
          { error: `unknown page op ${call.op}` },
          { status: 502 },
        );
    }
  };

  const channel: Channel = {
    fetch: async (request: Request) => {
      fetched.push(request.url);
      if (!request.url.endsWith("/op")) {
        throw new Error(`unexpected fetch ${request.url}`);
      }
      const body = (await request.json()) as BridgeCall;
      const call: BridgeCall = { op: body.op, args: body.args ?? {} };
      calls.push(call);
      return respond(call);
    },
    socket: async () => {
      throw new Error("no socket in tests");
    },
  };
  return { channel, calls, fetched };
}

function makeBridgeDriver(page: FakeBridgeOptions = {}, tabId = "") {
  const fake = fakeBridgeChannel(page);
  const driver = new BridgePageDriver(
    new BridgeClient(fake.channel),
    tabId,
  );
  return { driver, ...fake };
}

function bridgeInputOps(calls: BridgeCall[]): BridgeCall[] {
  return calls.filter((call) => call.op === "input");
}

function bridgeEvaluates(calls: BridgeCall[]): string[] {
  return calls
    .filter((call) => call.op === "evaluate")
    .map((call) => String(call.args["expression"] ?? ""));
}

describe("BridgePageDriver contract", () => {
  test("exposes the full interface surface", () => {
    const { driver } = makeBridgeDriver();
    const surface: PageDriver = driver;
    for (const method of [
      "navigate", "evaluate", "screenshot", "snapshot", "click",
      "type", "scroll", "waitFor", "pageText", "listTabs",
      "openTab", "closeTab", "activateTab", "close",
    ] as const) {
      expect(typeof surface[method]).toBe("function");
    }
  });

  test("the factory binds a client over the channel", () => {
    const fake = fakeBridgeChannel({});
    expect(bridgePageDriver(fake.channel)).toBeInstanceOf(
      BridgePageDriver,
    );
  });

  test("a bound tab_id rides page ops but not tabs ops", async () => {
    const { driver, calls } = makeBridgeDriver({}, "tab-2");
    await driver.navigate("https://example.com/");
    await driver.listTabs();
    expect(calls[0]!.args).toEqual({
      url: "https://example.com/",
      tab_id: "tab-2",
    });
    expect(calls[1]!.args).toEqual({ action: "list" });
  });

  test("close() sends nothing (the bridge is the browser)", async () => {
    const { driver, calls, fetched } = makeBridgeDriver();
    driver.close();
    expect(calls).toEqual([]);
    expect(fetched).toEqual([]);
  });
});

describe("BridgePageDriver trusted input", () => {
  test("click by coordinates is one input mouse_click op", async () => {
    const { driver, calls } = makeBridgeDriver();
    await driver.click({ x: 10, y: 20 });
    expect(calls).toEqual([
      { op: "input", args: { action: "mouse_click", x: 10, y: 20 } },
    ]);
  });

  test("click by ref resolves via the walker, never a bridge ref", async () => {
    const { driver, calls } = makeBridgeDriver({ elements: ELEMENTS });
    await driver.click({ ref: 2 });
    expect(bridgeEvaluates(calls)).toEqual([PAGE_WALKER_SCRIPT]);
    const input = bridgeInputOps(calls);
    expect(input).toEqual([
      { op: "input", args: { action: "mouse_click", x: 100, y: 200 } },
    ]);
    // The bridge's own ref scheme (data-fp-ref) must not leak in.
    expect(JSON.stringify(calls)).not.toContain("data-fp-ref");
  });

  test("click by unknown ref rejects and dispatches nothing", async () => {
    const { driver, calls } = makeBridgeDriver({ elements: ELEMENTS });
    await expect(driver.click({ ref: 9 })).rejects.toThrow(
      "ref 9 not found; run snapshot first",
    );
    expect(bridgeInputOps(calls)).toEqual([]);
  });

  test("click by selector resolves the center via evaluate", async () => {
    const { driver, calls } = makeBridgeDriver({
      rect: { x: 30, y: 40 },
    });
    await driver.click({ selector: "#next" });
    const expressions = bridgeEvaluates(calls);
    expect(expressions.length).toBe(1);
    expect(expressions[0]).toContain('querySelector("#next")');
    expect(bridgeInputOps(calls)).toEqual([
      { op: "input", args: { action: "mouse_click", x: 30, y: 40 } },
    ]);
  });

  test("click by missing selector rejects and dispatches nothing", async () => {
    const { driver, calls } = makeBridgeDriver({ rect: null });
    await expect(driver.click({ selector: "#gone" })).rejects.toThrow(
      "selector not found",
    );
    expect(bridgeInputOps(calls)).toEqual([]);
  });

  test("type by ref clicks, select-all, Backspace, insertText", async () => {
    const { driver, calls } = makeBridgeDriver({ elements: ELEMENTS });
    await driver.type({ ref: 1 }, "hello@example.com");
    expect(calls.map((call) => call.op)).toEqual([
      "evaluate", // walker, to resolve the ref
      "input",
      "input",
      "input",
      "input",
    ]);
    expect(bridgeInputOps(calls).map((call) => call.args)).toEqual([
      { action: "mouse_click", x: 50, y: 60 },
      { action: "key_press", key: "Control+a" },
      { action: "key_press", key: "Backspace" },
      { action: "insert_text", text: "hello@example.com" },
    ]);
  });

  test("type by selector honors clear:false and submits with Enter", async () => {
    const { driver, calls } = makeBridgeDriver({
      rect: { x: 30, y: 40 },
    });
    await driver.type({ selector: "#q" }, "abc", {
      clear: false,
      submit: true,
    });
    expect(bridgeInputOps(calls).map((call) => call.args)).toEqual([
      { action: "mouse_click", x: 30, y: 40 },
      { action: "insert_text", text: "abc" },
      { action: "key_press", key: "Enter" },
    ]);
  });

  test("type by selector clears by default", async () => {
    const { driver, calls } = makeBridgeDriver({
      rect: { x: 30, y: 40 },
    });
    await driver.type({ selector: "#q" }, "abc");
    const keys = bridgeInputOps(calls)
      .filter((call) => call.args["action"] === "key_press")
      .map((call) => call.args["key"]);
    expect(keys).toEqual(["Control+a", "Backspace"]);
  });

  test("type by missing selector rejects as element not found", async () => {
    const { driver, calls } = makeBridgeDriver({ rect: null });
    await expect(driver.type({ selector: "#gone" }, "x")).rejects.toThrow(
      "element not found",
    );
    expect(bridgeInputOps(calls)).toEqual([]);
  });

  test("scroll moves to the viewport center, then wheels", async () => {
    const { driver, calls } = makeBridgeDriver();
    await driver.scroll(400);
    expect(bridgeInputOps(calls).map((call) => call.args)).toEqual([
      { action: "mouse_move", x: 640, y: 400 },
      { action: "mouse_wheel", delta_x: 0, delta_y: 400 },
    ]);
  });

  test("input never routes through the bridge's semantic ops", async () => {
    const { driver, calls } = makeBridgeDriver({
      elements: ELEMENTS,
      rect: { x: 30, y: 40 },
    });
    await driver.click({ x: 1, y: 2 });
    await driver.click({ ref: 2 });
    await driver.click({ selector: "#next" });
    await driver.type({ ref: 1 }, "a");
    await driver.type({ selector: "#q" }, "b", { submit: true });
    await driver.scroll(-120);
    // The bridge's click/type/scroll ops embed its own ref scheme
    // and synthetic clear/scroll paths; the driver must not use
    // them, and no evaluated script may dispatch synthetic input.
    expect(
      calls.filter((call) => ["click", "type", "scroll"].includes(call.op)),
    ).toEqual([]);
    const synthetic =
      /dispatchEvent|MouseEvent|execCommand|\.click\(\)|\.value\s*=|window\.scrollBy/;
    for (const expression of bridgeEvaluates(calls)) {
      expect(expression).not.toMatch(synthetic);
    }
  });
});

describe("BridgePageDriver page operations", () => {
  test("navigate delegates to the navigate op", async () => {
    const { driver, calls } = makeBridgeDriver();
    await driver.navigate("https://example.com/");
    expect(calls).toEqual([
      { op: "navigate", args: { url: "https://example.com/" } },
    ]);
  });

  test("navigate surfaces the bridge envelope error", async () => {
    const { driver } = makeBridgeDriver({
      navigateError: "net::ERR_NAME_NOT_RESOLVED",
    });
    await expect(driver.navigate("https://gone.example/")).rejects.toThrow(
      "net::ERR_NAME_NOT_RESOLVED",
    );
  });

  test("evaluate unwraps the bridge result envelope", async () => {
    const { driver } = makeBridgeDriver({ evaluateValue: 42 });
    expect(await driver.evaluate("6 * 7")).toBe(42);
  });

  test("screenshot decodes the base64 capture", async () => {
    const { driver } = makeBridgeDriver();
    const bytes = await driver.screenshot();
    expect(new TextDecoder().decode(bytes)).toBe("fake-jpeg");
  });

  test("snapshot runs PAGE_WALKER_SCRIPT via the evaluate op", async () => {
    const { driver, calls } = makeBridgeDriver({ elements: ELEMENTS });
    expect(await driver.snapshot()).toEqual(ELEMENTS);
    // Not the bridge's own snapshot op (different ref scheme).
    expect(calls.map((call) => call.op)).toEqual(["evaluate"]);
    expect(calls[0]!.args["expression"]).toBe(PAGE_WALKER_SCRIPT);
  });

  test("pageText reads through the page_text op", async () => {
    const { driver, calls } = makeBridgeDriver({
      text: "page body text",
    });
    expect(await driver.pageText(500)).toBe("page body text");
    expect(calls).toEqual([
      { op: "page_text", args: { max_chars: 500 } },
    ]);
  });

  test("waitFor resolves when the bridge finds the text", async () => {
    const { driver, calls } = makeBridgeDriver({ waitFound: true });
    await driver.waitFor({ text: "Welcome", timeoutMs: 5_000 });
    expect(calls).toEqual([
      { op: "wait_for", args: { timeout_ms: 5_000, text: "Welcome" } },
    ]);
  });

  test("waitFor prefers text over selector, as the CDP poll does", async () => {
    const { driver, calls } = makeBridgeDriver({ waitFound: true });
    await driver.waitFor({ text: "Welcome", selector: "#also" });
    expect(calls[0]!.args).toEqual({
      timeout_ms: 10_000,
      text: "Welcome",
    });
  });

  test("waitFor rejects on timeout when the bridge finds nothing", async () => {
    const { driver } = makeBridgeDriver({ waitFound: false });
    await expect(
      driver.waitFor({ selector: "#never", timeoutMs: 0 }),
    ).rejects.toThrow("wait_for timeout");
  });
});

describe("BridgePageDriver tabs ride the tabs op", () => {
  test("list maps tab_id to id", async () => {
    const { driver } = makeBridgeDriver();
    expect(await driver.listTabs()).toEqual([
      { id: "tab-1", title: "One", url: "https://one.example/" },
      { id: "tab-2", title: "Two", url: "https://two.example/" },
    ]);
  });

  test("open returns the created tab from the after-list", async () => {
    const { driver } = makeBridgeDriver();
    expect(await driver.openTab("https://example.com/")).toEqual({
      id: "tab-3",
      title: "New",
      url: "https://example.com/",
    });
  });

  test("close and activate pass the target tab_id", async () => {
    const { driver, calls } = makeBridgeDriver();
    await driver.closeTab("tab-2");
    await driver.activateTab("tab-1");
    expect(calls).toEqual([
      { op: "tabs", args: { action: "close", tab_id: "tab-2" } },
      { op: "tabs", args: { action: "activate", tab_id: "tab-1" } },
    ]);
  });
});
