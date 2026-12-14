import { describe, expect, test } from "bun:test";
import {
  formatLeaseClock,
  QUALITY_PRESETS,
  reconnectDelayMs,
} from "../src/remote-player-logic";

describe("remote player helpers", () => {
  test("quality presets map smooth below clear", () => {
    expect(QUALITY_PRESETS.smooth.qualityLevel).toBeLessThan(
      QUALITY_PRESETS.clear.qualityLevel,
    );
    expect(QUALITY_PRESETS.smooth.compressionLevel).toBeGreaterThan(
      QUALITY_PRESETS.clear.compressionLevel,
    );
    for (const preset of Object.values(QUALITY_PRESETS)) {
      expect(preset.qualityLevel).toBeGreaterThanOrEqual(0);
      expect(preset.qualityLevel).toBeLessThanOrEqual(9);
      expect(preset.compressionLevel).toBeGreaterThanOrEqual(0);
      expect(preset.compressionLevel).toBeLessThanOrEqual(9);
    }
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
