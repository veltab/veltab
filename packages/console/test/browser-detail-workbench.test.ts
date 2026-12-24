import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserProfile } from "../src/adapter";
import {
  DETAIL_FALLBACK_POLL_MS,
  mergeProfileEvent,
  subscribeConsoleEvents,
} from "../src/browser-detail-workbench";
import {
  composeProxyUri,
  isValidProxy,
  parseProxyUri,
} from "../src/proxy-uri";

const src = (name: string) =>
  readFileSync(join(import.meta.dir, "..", "src", name), "utf8");

const baseProfile = {
  id: "p1",
  displayName: "Shop A",
  state: "running",
  controller: "automation",
  timezone: "Asia/Shanghai",
  language: "zh-CN",
  tags: [],
  proxyUriMasked: "http://•••@proxy.example:8080",
  connection: { cdpEndpoint: "https://x/cdp/p1" },
  lease: { holderType: "automation", expiresAt: "2026-12-16T10:00:00Z" },
} as unknown as BrowserProfile;

describe("mergeProfileEvent", () => {
  test("applies pushed status/controller/lease fields", () => {
    const next = mergeProfileEvent(baseProfile, {
      ...baseProfile,
      controller: "human",
      lease: { holderType: "human", holder: "ops", expiresAt: null },
    });
    expect(next.controller).toBe("human");
    expect(next.lease?.holderType).toBe("human");
    expect(next.lease?.expiresAt).toBeNull();
  });

  test("omitted summary fields keep displayed values; explicit null clears", () => {
    const summary = {
      id: "p1",
      state: "stopped",
      lease: null,
    } as unknown as BrowserProfile;
    const next = mergeProfileEvent(baseProfile, summary);
    expect(next.state).toBe("stopped");
    expect(next.lease).toBeNull();
    expect(next.proxyUriMasked).toBe("http://•••@proxy.example:8080");
    expect(next.connection?.cdpEndpoint).toBe("https://x/cdp/p1");
    expect(next.displayName).toBe("Shop A");
  });
});

describe("subscribeConsoleEvents", () => {
  test("returns null for adapters without the channel", () => {
    expect(subscribeConsoleEvents({} as never, () => {})).toBeNull();
  });

  test("returns null when subscribe throws instead of breaking the page", () => {
    const adapter = {
      subscribeEvents: () => {
        throw new Error("no channel");
      },
    };
    expect(subscribeConsoleEvents(adapter as never, () => {})).toBeNull();
  });

  test("wires the callback through and returns the unsubscribe", () => {
    let seen = "";
    const off = () => {};
    const adapter = {
      subscribeEvents: (cb: (e: { type: string }) => void) => {
        cb({ type: "profile-removed" });
        return off;
      },
    };
    const unsub = subscribeConsoleEvents(adapter as never, (e) => {
      seen = e.type;
    });
    expect(seen).toBe("profile-removed");
    expect(unsub).toBe(off);
  });
});

describe("detail sync wiring (source)", () => {
  const detail = src("browser-detail.tsx");

  test("fallback poll is >=120s, never the old 15s full reload", () => {
    expect(DETAIL_FALLBACK_POLL_MS).toBeGreaterThanOrEqual(120_000);
    expect(detail).toContain("DETAIL_FALLBACK_POLL_MS");
    expect(detail).not.toContain("useVisiblePolling(() => void load(), 15000)");
  });

  test("detail consumes the event subscription contract", () => {
    expect(detail).toContain("subscribeConsoleEvents");
    expect(detail).toContain("profile-upsert");
    expect(detail).toContain("profile-removed");
  });

  test("event handler merges into detail only and never writes a settings form", () => {
    const start = detail.indexOf("subscribeConsoleEvents(adapter");
    const block = detail.slice(start, detail.indexOf("}, [adapter", start));
    expect(block).not.toContain("setForm");
    expect(block).toContain("mergeProfileEvent");
  });

  test("no collapsible section cards or section state remain", () => {
    expect(detail).not.toContain("SectionCard");
    expect(detail).not.toContain("loadSectionState");
    expect(detail).not.toContain("saveSectionState");
  });

  test("profile reset never writes dialog state; the dialog derives from the URL", () => {
    // Regression: dialog state used to be written by three paths
    // — a useState seed from urlDialog, a URL-sync effect, and
    // this reset effect (a blanket setDialog(null) at first,
    // later a reseed through a urlDialogRef mirror). Any slip in
    // that chain silently dropped a cold-loaded dialog sub-view
    // (/browsers/<id>/snapshots, /vault, /extensions, /logs).
    // The dialog now derives from the route during render via
    // resolveDetailDialog (detail-dialog-state.ts), so no effect
    // may write dialog state at all.
    const start = detail.indexOf("initialRef.current?.id === profileId");
    const block = detail.slice(
      start,
      detail.indexOf("}, [load, profileId]);", start),
    );
    expect(block).not.toContain("setDialog");
    expect(detail).toContain("resolveDetailDialog(dialogState, urlDialog)");
    expect(detail).not.toContain("urlDialogRef");
  });

  test("insights keeps last good data on a failed refresh and offers retry", () => {
    // Regression: allSettled used to map a rejected operations fetch
    // to [] so one flaky poll rendered "No recent operations".
    const settledAt = detail.indexOf("Promise.allSettled([");
    const block = detail.slice(
      settledAt,
      detail.indexOf("} finally {", settledAt),
    );
    expect(block).toContain('opsResult.status === "fulfilled"');
    expect(block).not.toContain(": []");
    expect(block).toContain("setInsightsFailed");
    expect(detail).toContain("INSIGHTS_POLL_MS");
    expect(detail).not.toContain("void loadInsights(), 5000");
  });
});

describe("proxy uri split/compose", () => {
  test("parses supported schemes and preserves the address part", () => {
    expect(parseProxyUri("http://proxy.example:8080")).toEqual({
      scheme: "http",
      address: "proxy.example:8080",
    });
    expect(
      parseProxyUri("socks5://user:pass@proxy.example.com:1080"),
    ).toEqual({
      scheme: "socks5",
      address: "user:pass@proxy.example.com:1080",
    });
    expect(parseProxyUri("https://proxy.example:8443")).toEqual({
      scheme: "https",
      address: "proxy.example:8443",
    });
    expect(parseProxyUri("socks5h://proxy.example:1080")).toEqual({
      scheme: "socks5",
      address: "proxy.example:1080",
    });
    expect(parseProxyUri("socks4://user@proxy.example:1080")).toEqual({
      scheme: "socks4",
      address: "user@proxy.example:1080",
    });
  });

  test("rejects empty, maskless and unsupported input", () => {
    expect(parseProxyUri("")).toBeNull();
    expect(parseProxyUri("http://")).toBeNull();
    expect(parseProxyUri("ftp://proxy.example")).toBeNull();
    expect(parseProxyUri("not a uri")).toBeNull();
  });

  test("composed URI is accepted by the shape check", () => {
    const uri = composeProxyUri("https", "user:pass@proxy.example:8443");
    expect(uri).toBe("https://user:pass@proxy.example:8443");
    expect(isValidProxy(uri)).toBe(true);
    expect(isValidProxy(composeProxyUri("socks5", "proxy.example:1080"))).toBe(
      true,
    );
    expect(isValidProxy(composeProxyUri("socks4", "user@proxy.example:1080"))).toBe(
      true,
    );
  });
});
