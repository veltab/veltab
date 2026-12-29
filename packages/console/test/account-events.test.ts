import { describe, expect, test } from "bun:test";
import type { BrowserAdapter, BrowserProfile } from "../src/adapter";
import {
  FALLBACK_POLL_INTERVAL_MS,
  STARTING_POLL_INTERVAL_MS,
  subscribeAccountEvents,
  type ConsoleEvent,
} from "../src/browser-shared";

const profile = { id: "prf_1" } as BrowserProfile;

describe("subscribeAccountEvents", () => {
  test("adapter without subscribeEvents is a no-op (open-source downgrade)", () => {
    const adapter = {} as BrowserAdapter;
    const events: ConsoleEvent[] = [];
    const unsubscribe = subscribeAccountEvents(adapter, (e) =>
      events.push(e),
    );
    expect(typeof unsubscribe).toBe("function");
    expect(() => unsubscribe()).not.toThrow();
    expect(events).toHaveLength(0);
  });

  test("forwards events and returns the adapter's unsubscribe", () => {
    let callback: ((e: ConsoleEvent) => void) | null = null;
    let unsubscribed = false;
    const adapter = {
      subscribeEvents: (cb: (e: ConsoleEvent) => void) => {
        callback = cb;
        return () => {
          unsubscribed = true;
        };
      },
    } as BrowserAdapter;
    const events: ConsoleEvent[] = [];
    const unsubscribe = subscribeAccountEvents(adapter, (e) =>
      events.push(e),
    );
    callback!({ type: "profile-upsert", profile });
    callback!({ type: "profile-removed", profileId: "prf_2" });
    expect(events).toEqual([
      { type: "profile-upsert", profile },
      { type: "profile-removed", profileId: "prf_2" },
    ]);
    unsubscribe();
    expect(unsubscribed).toBe(true);
  });

  test("fallback poll interval is at least 120s", () => {
    expect(FALLBACK_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(120_000);
  });

  test("starting poll interval is a short cadence inside 3-5s", () => {
    expect(STARTING_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(3_000);
    expect(STARTING_POLL_INTERVAL_MS).toBeLessThanOrEqual(5_000);
    expect(STARTING_POLL_INTERVAL_MS).toBeLessThan(FALLBACK_POLL_INTERVAL_MS);
  });

  test("forwards profile-changed invalidations untouched", () => {
    let callback: ((e: ConsoleEvent) => void) | null = null;
    const adapter = {
      subscribeEvents: (cb: (e: ConsoleEvent) => void) => {
        callback = cb;
        return () => {};
      },
    } as BrowserAdapter;
    const events: ConsoleEvent[] = [];
    subscribeAccountEvents(adapter, (e) => events.push(e));
    callback!({ type: "profile-changed", profileId: "prf_7" });
    expect(events).toEqual([
      { type: "profile-changed", profileId: "prf_7" },
    ]);
  });
});
