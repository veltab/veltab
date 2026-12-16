import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserProfile } from "../src/adapter";
import {
  DETAIL_FALLBACK_POLL_MS,
  DETAIL_SECTION_DEFAULT_OPEN,
  loadSectionState,
  mergeProfileEvent,
  saveSectionState,
  subscribeConsoleEvents,
} from "../src/browser-detail-workbench";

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

describe("section state persistence (per profile)", () => {
  function fakeStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
  }

  test("defaults: frequent sections open, low-frequency closed", () => {
    const state = loadSectionState("p1", fakeStorage());
    expect(state).toEqual(DETAIL_SECTION_DEFAULT_OPEN);
    expect(state.proxy).toBe(true);
    expect(state.danger).toBe(false);
  });

  test("round-trips per profile without leaking across profiles", () => {
    const storage = fakeStorage();
    const state = loadSectionState("p1", storage);
    saveSectionState("p1", { ...state, logs: true, proxy: false }, storage);
    const restored = loadSectionState("p1", storage);
    expect(restored.logs).toBe(true);
    expect(restored.proxy).toBe(false);
    expect(loadSectionState("p2", storage).logs).toBe(false);
  });

  test("corrupt stored JSON falls back to defaults", () => {
    const storage = fakeStorage();
    storage.setItem("veltab:detail-sections:p1", "{nope");
    expect(loadSectionState("p1", storage)).toEqual(
      DETAIL_SECTION_DEFAULT_OPEN,
    );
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

  test("background updates never write the settings form after hydration", () => {
    // The only form writes are user edits, save/reset paths and the
    // pre-hydration seed; the event handler merges into `detail`
    // only. Guard: no setForm inside the subscription effect block.
    const start = detail.indexOf("subscribeConsoleEvents(adapter");
    const block = detail.slice(start, detail.indexOf("}, [adapter", start));
    expect(block).not.toContain("setForm");
    expect(block).toContain("mergeProfileEvent");
  });
});
