import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { BrowserAdapter, ProxyInfo } from "../src/adapter";
import { ProxyPicker } from "../src/proxy-picker";
import type { ProxyPickerValue } from "../src/proxy-selection";

const proxyRow: ProxyInfo = {
  id: "prx_1",
  displayName: "US residential",
  protocol: "socks5",
  host: "proxy.example.com",
  port: 1080,
  address: "proxy.example.com:1080",
  region: null,
  exitIp: "203.0.113.7",
  exitCountry: "United States",
  exitRegion: null,
  exitCity: "New York",
  exitTimezone: "America/New_York",
  exitLanguage: "en-US",
  note: "",
  hasAuth: true,
  status: "ok",
  latencyMs: 120,
  lastCheckedAt: "2026-12-30T00:00:00Z",
  lastError: null,
  profiles: [],
  createTime: "2026-12-23T00:00:00Z",
  updateTime: "2026-12-23T00:00:00Z",
};

function adapterWith(capabilities: Record<string, boolean>): BrowserAdapter {
  return {
    capabilities,
    listProxies: async () => [proxyRow],
    createProxy: async () => proxyRow,
    proxyCheckUri: async () => ({ ok: true }),
  } as unknown as BrowserAdapter;
}

function render(value: ProxyPickerValue, capabilities: Record<string, boolean>) {
  // SSR inserts <!-- --> between adjacent text nodes; strip them
  // so assertions read the visible text.
  return renderToString(
    createElement(ProxyPicker, {
      adapter: adapterWith(capabilities),
      locale: "en",
      value,
      onChange: () => {},
      libraryProxies: [proxyRow],
    }),
  ).replaceAll("<!-- -->", "");
}

describe("ProxyPicker", () => {
  test("library mode lists entries with exit place, ip and latency", () => {
    const html = render(
      { kind: "library", proxyId: "prx_1" },
      { proxies: true, proxyUriCheck: true },
    );
    expect(html).toContain("US residential");
    expect(html).toContain("socks5://proxy.example.com:1080");
    expect(html).toContain("United States · New York");
    expect(html).toContain("203.0.113.7");
    expect(html).toContain("120 ms");
    // The recorded exit drives the calibration consequence line.
    expect(html).toContain("America/New_York");
    expect(html).toContain("en-US");
  });

  test("empty library shows the paste hint instead of a blank list", () => {
    const html = renderToString(
      createElement(ProxyPicker, {
        adapter: adapterWith({ proxies: true }),
        locale: "en",
        value: { kind: "library", proxyId: null },
        onChange: () => {},
        libraryProxies: [],
      }),
    );
    expect(html).toContain("No proxies in the library yet");
  });

  test("manual mode shows the parse preview and a check action when the capability is on", () => {
    const html = render(
      {
        kind: "manual",
        uri: "socks5://alice:s3cret@proxy.example.com:1080",
        saveToLibrary: false,
      },
      { proxies: true, proxyUriCheck: true },
    );
    expect(html).toContain("socks5");
    expect(html).toContain("proxy.example.com:1080");
    expect(html).toContain("Test");
    expect(html).toContain("Also save to the proxy library");
    // The typed URI lives only in the input's value; the preview
    // chips hint at credentials without repeating them.
    expect(html.split("s3cret").length - 1).toBe(1);
  });

  test("manual mode without the check capability shows the auto-detect note", () => {
    const html = render(
      { kind: "manual", uri: "socks5://proxy.example.com:1080", saveToLibrary: false },
      { proxies: true },
    );
    expect(html).toContain("detected automatically when the browser is created");
    expect(html).not.toContain(">Test<");
  });

  test("direct mode explains the server-exit calibration", () => {
    const html = render({ kind: "direct" }, { proxies: true, proxyUriCheck: true });
    expect(html).toContain("server&#x27;s own exit");
  });

  test("without the proxies capability the library mode is not offered", () => {
    const html = render(
      { kind: "manual", uri: "", saveToLibrary: false },
      {},
    );
    expect(html).not.toContain("Proxy library");
    expect(html).toContain("Paste link");
    expect(html).toContain("Direct");
  });

  test("manual mode without the library never offers save-to-library, even though the adapter has createProxy", () => {
    // Cloud shape: the shared http-adapter always implements
    // createProxy, but the proxies capability is off, so the
    // library is unreachable and the switch must not render.
    const html = render(
      {
        kind: "manual",
        uri: "socks5://proxy.example.com:1080",
        saveToLibrary: false,
      },
      {},
    );
    expect(html).not.toContain("Also save to the proxy library");
  });

  test("auto-detect note shows in manual mode before anything is pasted", () => {
    const html = render(
      { kind: "manual", uri: "", saveToLibrary: false },
      { proxies: true },
    );
    expect(html).toContain("detected automatically when the browser is created");
  });
});
