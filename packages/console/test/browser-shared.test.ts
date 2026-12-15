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

describe("isValidProxy", () => {
  test("accepts the supported schemes with a host", async () => {
    const { isValidProxy } = await import("../src/browser-shared");
    expect(isValidProxy("socks5://user:pass@proxy.example.com:1080")).toBe(true);
    expect(isValidProxy("socks5h://proxy.example.com:1080")).toBe(true);
    expect(isValidProxy("http://proxy.example.com:8080")).toBe(true);
    expect(isValidProxy("https://proxy.example.com:8443")).toBe(true);
  });

  test("rejects bad schemes, missing hosts and non-URIs", async () => {
    const { isValidProxy } = await import("../src/browser-shared");
    expect(isValidProxy("ftp://proxy.example.com")).toBe(false);
    expect(isValidProxy("socks5://")).toBe(false);
    expect(isValidProxy("not a uri")).toBe(false);
    expect(isValidProxy("")).toBe(false);
  });
});
