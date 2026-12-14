import { describe, expect, test } from "bun:test";
import {
  buildKasmEmbedUrl,
  clearEntitled,
  formatLeaseClock,
  kasmQualityMessage,
  newWatcherId,
  QUALITY_PRESETS,
  reconnectDelayMs,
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
    expect(url).toContain("quality=4");
    expect(url).toContain("framerate=15");
    expect(url).toContain("resize=scale");
    expect(url).not.toContain("show_control_bar");
    expect(url).not.toContain("viewOnly");
    // The token-scoped websocket path survives for the client.
    expect(url).toContain("token%3Dtok");
  });

  test("embed url for control clear session", () => {
    const url = buildKasmEmbedUrl(
      session({ mode: "control" }),
      "clear",
      "original",
    );
    expect(url).toContain("view_only=false");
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
