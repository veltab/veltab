import { describe, expect, test } from "bun:test";
import type { Channel, WsLike } from "@veltab/host";
import { maximizeFirstWindow } from "../src/window";

// ----------------------------------------------------------------
// Fake CDP transport: a channel whose fetch serves /json/list and
// whose webSocket returns a scripted WsLike that records calls.

interface CdpCall {
  method: string;
  params: Record<string, unknown>;
}

class FakeWs implements WsLike {
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly calls: CdpCall[] = [];
  closed = false;

  constructor(private readonly windowId: number | null) {}

  send(data: string | Uint8Array): void {
    const msg = JSON.parse(String(data)) as {
      id: number;
      method: string;
      params?: Record<string, unknown>;
    };
    this.calls.push({ method: msg.method, params: msg.params ?? {} });
    let result: unknown = {};
    if (msg.method === "Browser.getWindowForTarget") {
      result =
        this.windowId === null
          ? {}
          : {
              windowId: this.windowId,
              bounds: { windowState: "normal" },
            };
    }
    this.onmessage?.({
      data: JSON.stringify({ id: msg.id, result }),
    });
  }

  close(): void {
    this.closed = true;
  }
}

function fakeChannel(pages: unknown[], ws: FakeWs): Channel {
  return {
    async fetch(request: Request) {
      const path = new URL(request.url).pathname;
      if (path === "/json/list") {
        return new Response(JSON.stringify(pages), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    },
    async socket() {
      throw new Error("no raw tcp in fake");
    },
    async webSocket() {
      return ws;
    },
  };
}

const PAGE = {
  id: "page-1",
  title: "Example",
  url: "https://example.com",
  type: "page",
  webSocketDebuggerUrl: "ws://probe/devtools/page/page-1",
};

describe("maximizeFirstWindow", () => {
  test("maximizes the first page window over CDP", async () => {
    const ws = new FakeWs(42);
    await maximizeFirstWindow(fakeChannel([PAGE], ws));
    expect(ws.calls).toEqual([
      {
        method: "Browser.getWindowForTarget",
        params: { targetId: "page-1" },
      },
      {
        method: "Browser.setWindowBounds",
        params: { windowId: 42, bounds: { windowState: "maximized" } },
      },
    ]);
    expect(ws.closed).toBe(true);
  });

  test("fails without a page target and never dials", async () => {
    const ws = new FakeWs(42);
    await expect(maximizeFirstWindow(fakeChannel([], ws))).rejects.toThrow(
      "no page target",
    );
    expect(ws.calls).toEqual([]);
  });

  test("fails when the target has no window; bounds never set", async () => {
    const ws = new FakeWs(null);
    await expect(
      maximizeFirstWindow(fakeChannel([PAGE], ws)),
    ).rejects.toThrow("no window for target");
    expect(ws.calls.map((call) => call.method)).toEqual([
      "Browser.getWindowForTarget",
    ]);
    expect(ws.closed).toBe(true);
  });
});
