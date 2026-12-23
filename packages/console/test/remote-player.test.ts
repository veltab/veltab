import { describe, expect, test } from "bun:test";
import {
  buildKasmEmbedUrl,
  clearEntitled,
  formatLeaseClock,
  kasmQualityMessage,
  newWatcherId,
  nextNullLeasePolls,
  QUALITY_PRESETS,
  reconnectDelayMs,
  restoreLiveMode,
  shouldExitControlView,
  STALE_CONTROL_NULL_LEASE_POLLS,
  statusFromKasmState,
  WATCH_HEARTBEAT_MS,
} from "../src/remote-player-logic";
import type { RemoteSession } from "../src/adapter";

const session = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  wsUrl: "ws://host/takeover/p1/websockify?mode=watch&token=tok",
  pageUrl:
    "/takeover/p1/vnc.html?autoconnect=true&resize=scale&view_only=true&path=takeover%2Fp1%2Fwebsockify%3Fmode%3Dwatch%26token%3Dtok&token=tok",
  mode: "watch",
  ...over,
});

describe("remote player helpers", () => {
  test("quality presets map smooth below clear", () => {
    expect(QUALITY_PRESETS.smooth.quality).toBeLessThan(
      QUALITY_PRESETS.clear.quality,
    );
    expect(QUALITY_PRESETS.smooth.frameRate).toBeLessThan(
      QUALITY_PRESETS.clear.frameRate,
    );
    expect(QUALITY_PRESETS.smooth.videoQuality).toBeLessThan(
      QUALITY_PRESETS.clear.videoQuality,
    );
    expect(QUALITY_PRESETS.smooth.dynamicQualityMax).toBe(5);
    expect(QUALITY_PRESETS.clear.dynamicQualityMax).toBe(9);
  });

  test("embed url sets shell-owned client settings and hides the control bar", () => {
    const url = buildKasmEmbedUrl(session(), "smooth", "fit");
    expect(url.startsWith("/takeover/p1/vnc.html?")).toBe(true);
    expect(url).toContain("view_only=true");
    // Watch sessions get a fully transparent server cursor, so
    // the client's dot-cursor fallback must be on or the local
    // pointer disappears over the canvas.
    expect(url).toContain("show_dot=true");
    expect(url).toContain("quality=4");
    expect(url).toContain("framerate=15");
    expect(url).toContain("resize=scale");
    expect(url).not.toContain("show_control_bar");
    expect(url).not.toContain("viewOnly");
    // The token-scoped websocket path survives for the client.
    expect(url).toContain("token%3Dtok");
    // The page URL's `path` setting survives verbatim: the
    // Kasm client reads it from the framed URL's query to
    // build its WebSocket URL, so dropping it would send the
    // socket to the server root's default `websockify`.
    expect(url).toContain(
      "path=takeover%2Fp1%2Fwebsockify%3Fmode%3Dwatch%26token%3Dtok",
    );
  });

  test("embed url carries the console locale for the client", () => {
    expect(buildKasmEmbedUrl(session(), "smooth", "fit", "zh-CN")).toContain(
      "lang=zh_CN",
    );
    expect(buildKasmEmbedUrl(session(), "smooth", "fit", "zh-TW")).toContain(
      "lang=zh_TW",
    );
    expect(buildKasmEmbedUrl(session(), "smooth", "fit", "ja")).toContain(
      "lang=ja",
    );
    expect(buildKasmEmbedUrl(session(), "smooth", "fit")).not.toContain(
      "lang=",
    );
  });

  test("embed url for control clear session", () => {
    const url = buildKasmEmbedUrl(
      session({ mode: "control" }),
      "clear",
      "original",
    );
    expect(url).toContain("view_only=false");
    // Control sessions receive the real server cursor; the dot
    // fallback is pinned off so the framed URL is deterministic.
    expect(url).toContain("show_dot=false");
    expect(url).toContain("quality=8");
    expect(url).toContain("resize=off");
  });

  test("clear entitlement falls back to the tier for older adapters", () => {
    expect(clearEntitled(session({ qualityTier: "smooth" }))).toBe(false);
    expect(clearEntitled(session({ qualityTier: "clear" }))).toBe(true);
    expect(clearEntitled(session())).toBe(true);
    expect(
      clearEntitled(
        session({ qualityTier: "clear", clearQualityEntitled: false }),
      ),
    ).toBe(false);
  });

  test("quality message drives the framed client postMessage seam", () => {
    expect(kasmQualityMessage("smooth")).toEqual({
      action: "setvideoquality",
      qualityLevel: 1,
      frameRate: 15,
    });
    expect(kasmQualityMessage("clear").qualityLevel).toBe(3);
  });

  test("kasm connection states map to shell statuses", () => {
    expect(statusFromKasmState("connected")).toBe("connected");
    expect(statusFromKasmState("reconnecting")).toBe("reconnecting");
    expect(statusFromKasmState("connecting")).toBe("connecting");
    expect(statusFromKasmState("disconnected")).toBe("disconnected");
    expect(statusFromKasmState("bogus")).toBeNull();
  });

  test("reconnect backoff grows exponentially and caps", () => {
    expect(reconnectDelayMs(0)).toBe(1000);
    expect(reconnectDelayMs(1)).toBe(2000);
    expect(reconnectDelayMs(2)).toBe(4000);
    expect(reconnectDelayMs(20)).toBe(15000);
  });

  test("lease clock formats mm:ss and clamps negatives", () => {
    expect(formatLeaseClock(0)).toBe("00:00");
    expect(formatLeaseClock(-5000)).toBe("00:00");
    expect(formatLeaseClock(61000)).toBe("01:01");
    expect(formatLeaseClock(10 * 60 * 1000)).toBe("10:00");
    expect(formatLeaseClock(65 * 60 * 1000)).toBe("65:00");
  });
});

describe("stale control view detection", () => {
  test("null-lease poll counter increments on absence, resets on presence", () => {
    expect(nextNullLeasePolls(0, false)).toBe(1);
    expect(nextNullLeasePolls(1, false)).toBe(2);
    expect(nextNullLeasePolls(7, false)).toBe(8);
    expect(nextNullLeasePolls(7, true)).toBe(0);
    expect(nextNullLeasePolls(0, true)).toBe(0);
  });

  test("one no-lease poll is not enough to exit the control view", () => {
    // A single flaky status read must not kick a real controller.
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: false,
        consecutiveNullLeasePolls: STALE_CONTROL_NULL_LEASE_POLLS - 1,
      }),
    ).toBe(false);
  });

  test("consecutive no-lease polls exit the control view", () => {
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: false,
        consecutiveNullLeasePolls: STALE_CONTROL_NULL_LEASE_POLLS,
      }),
    ).toBe(true);
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: false,
        consecutiveNullLeasePolls: STALE_CONTROL_NULL_LEASE_POLLS + 3,
      }),
    ).toBe(true);
  });

  test("a present lease never exits, whatever the counter says", () => {
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: true,
        consecutiveNullLeasePolls: 99,
      }),
    ).toBe(false);
  });

  test("watch and idle views never exit", () => {
    for (const liveMode of ["watch", null] as const) {
      expect(
        shouldExitControlView({
          liveMode,
          leasePresent: false,
          consecutiveNullLeasePolls: 99,
        }),
      ).toBe(false);
    }
  });

  test("cold mount restores control for a self-held human lease", () => {
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "human",
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("control");
  });

  test("cold mount explicit ?live= wins over the lease guess", () => {
    expect(
      restoreLiveMode({
        wanted: "watch",
        leaseHolderType: "human",
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
    expect(
      restoreLiveMode({
        wanted: "control",
        leaseHolderType: null,
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("control");
  });

  test("cold mount without a human lease enters watch (ADR-0041)", () => {
    // Opening the detail page of a running profile shows the
    // picture directly; watch is view-only, so an automation lease
    // or no lease at all both land in watch.
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "automation",
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: null,
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: undefined,
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
  });

  test("the watch fallback never undoes a deliberate exit", () => {
    // Disconnect drops the live session mid-mount; the fallback
    // must not re-enter watch on the next poll (ADR-0014 guards
    // cover the fallback too, not just the control restore).
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: null,
        hadLiveSession: true,
        restoreAttempted: false,
      }),
    ).toBeNull();
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: null,
        hadLiveSession: false,
        restoreAttempted: true,
      }),
    ).toBeNull();
  });

  test("no restore after a live session existed in this mount (ADR-0014)", () => {
    // The Return to AI regression: the release drops the live
    // session while the polled detail still shows the just-freed
    // lease; restoring here re-issues a control session, whose
    // issuance re-acquires the lease and undoes the release.
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "human",
        hadLiveSession: true,
        restoreAttempted: false,
      }),
    ).toBeNull();
    expect(
      restoreLiveMode({
        wanted: "control",
        leaseHolderType: "human",
        hadLiveSession: true,
        restoreAttempted: false,
      }),
    ).toBeNull();
  });

  test("restore is attempted at most once per mount", () => {
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "human",
        hadLiveSession: false,
        restoreAttempted: true,
      }),
    ).toBeNull();
  });
});

describe("watch presence", () => {
  test("heartbeat period stays well inside the 90s watcher window", () => {
    // Server watcher liveness is 90s in both editions; the beat
    // must land at least twice per window or the count flaps to 0.
    expect(WATCH_HEARTBEAT_MS).toBeLessThan(45_000);
  });

  test("watcher ids are unique per player instance and key-safe", () => {
    const a = newWatcherId();
    const b = newWatcherId();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(/^[A-Za-z0-9_-]+$/.test(a)).toBe(true);
  });
});
