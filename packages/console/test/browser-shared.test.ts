import { afterEach, describe, expect, test } from "bun:test";
import type { BrowserAdapter } from "../src/adapter";
import {
  openRemoteWindow,
  stopRemoteHeartbeat,
} from "../src/remote-window";

describe("openRemoteWindow", () => {
  const origWindow = globalThis.window;

  afterEach(() => {
    stopRemoteHeartbeat("prof-1");
    globalThis.window = origWindow;
  });

  test("does not register a heartbeat interval when popup is blocked", async () => {
    let intervals = 0;
    globalThis.window = {
      open: () => null,
      setInterval: (() => {
        intervals += 1;
        return 1;
      }) as unknown as typeof window.setInterval,
      clearInterval: (() => {}) as unknown as typeof window.clearInterval,
    } as unknown as Window & typeof globalThis;

    const adapter = {
      remoteUrl: async () => ({ url: "https://example.com/vnc" }),
      lease: async () => ({}),
    } as unknown as BrowserAdapter;

    await openRemoteWindow(adapter, "prof-1", "control");
    expect(intervals).toBe(0);
  });

  test("registers a heartbeat interval when control popup opens", async () => {
    let intervals = 0;
    let cleared = 0;
    const popup = { closed: false, location: { href: "" }, close: () => {} };
    globalThis.window = {
      open: () => popup,
      setInterval: (() => {
        intervals += 1;
        return 42;
      }) as unknown as typeof window.setInterval,
      clearInterval: (() => {
        cleared += 1;
      }) as unknown as typeof window.clearInterval,
    } as unknown as Window & typeof globalThis;

    const adapter = {
      remoteUrl: async () => ({ url: "https://example.com/vnc" }),
      lease: async () => ({}),
    } as unknown as BrowserAdapter;

    await openRemoteWindow(adapter, "prof-1", "control");
    expect(popup.location.href).toBe("https://example.com/vnc");
    expect(intervals).toBe(1);
    stopRemoteHeartbeat("prof-1");
    expect(cleared).toBe(1);
  });
});

describe("live intent helpers", () => {
  const origWindow = globalThis.window;

  afterEach(() => {
    globalThis.window = origWindow;
  });

  const stubStorage = () => {
    const store = new Map<string, string>();
    globalThis.window = {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    } as unknown as Window & typeof globalThis;
    return store;
  };

  test("set then take returns control once", async () => {
    stubStorage();
    const { setLiveIntent, takeLiveIntent } = await import(
      "../src/browser-shared"
    );
    setLiveIntent("prof-1", "control");
    expect(takeLiveIntent("prof-1")).toBe("control");
    expect(takeLiveIntent("prof-1")).toBeNull();
  });

  test("take returns null without a stored intent", async () => {
    stubStorage();
    const { takeLiveIntent } = await import("../src/browser-shared");
    expect(takeLiveIntent("prof-1")).toBeNull();
  });

  test("take ignores stale intents older than 60 seconds", async () => {
    const store = stubStorage();
    store.set(
      "veltab.liveIntent:prof-1",
      JSON.stringify({ mode: "control", at: Date.now() - 61_000 }),
    );
    const { takeLiveIntent } = await import("../src/browser-shared");
    expect(takeLiveIntent("prof-1")).toBeNull();
  });

  test("take returns null for malformed JSON", async () => {
    const store = stubStorage();
    store.set("veltab.liveIntent:prof-1", "{not json");
    const { takeLiveIntent } = await import("../src/browser-shared");
    expect(takeLiveIntent("prof-1")).toBeNull();
  });
});

describe("quotaStopReason", () => {
  test("recognizes only the two quota reasons on stopped profiles", async () => {
    const { quotaStopReason } = await import("../src/browser-shared");
    expect(
      quotaStopReason({ state: "stopped", stopReason: "active_hours_limit" }),
    ).toBe("active_hours_limit");
    expect(
      quotaStopReason({ state: "stopped", stopReason: "overage_cap" }),
    ).toBe("overage_cap");
    expect(quotaStopReason({ state: "stopped", stopReason: "idle" })).toBeNull();
    expect(quotaStopReason({ state: "stopped", stopReason: null })).toBeNull();
    expect(quotaStopReason({ state: "stopped" })).toBeNull();
    expect(
      quotaStopReason({ state: "running", stopReason: "active_hours_limit" }),
    ).toBeNull();
  });
});

describe("isValidProxy", () => {
  test("accepts the supported schemes with a host", async () => {
    const { isValidProxy } = await import("../src/proxy-uri");
    expect(isValidProxy("socks4://user@proxy.example.com:1080")).toBe(true);
    expect(isValidProxy("socks5://user:pass@proxy.example.com:1080")).toBe(true);
    expect(isValidProxy("socks5h://proxy.example.com:1080")).toBe(true);
    expect(isValidProxy("http://proxy.example.com:8080")).toBe(true);
    expect(isValidProxy("https://proxy.example.com:8443")).toBe(true);
  });

  test("rejects bad schemes, missing hosts and non-URIs", async () => {
    const { isValidProxy } = await import("../src/proxy-uri");
    expect(isValidProxy("ftp://proxy.example.com")).toBe(false);
    expect(isValidProxy("socks5://")).toBe(false);
    expect(isValidProxy("not a uri")).toBe(false);
    expect(isValidProxy("")).toBe(false);
  });
});
