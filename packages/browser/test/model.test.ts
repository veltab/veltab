import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { screenForSeed, screenSizeForSeed } from "../src/model";

/**
 * The persona screen draw is replicated from the engine's own
 * derivation (SplitMix64 master seed -> MT19937-64 -> the five
 * weighted draws in source order). The oracle fixture is the
 * reference implementation's output for 10,000 seeds; agreement
 * must be total, because a single divergent draw means every
 * unpinned screen prediction is suspect. (The launch itself pins
 * the screen to the framebuffer — ADR-0056 — so this model is
 * the reference for what the draw WOULD report, and the guest
 * screen fallback.)
 */
describe("screenForSeed", () => {
  test("agrees with the engine reference on all 10,000 oracle seeds", () => {
    const fixture = readFileSync(
      join(import.meta.dir, "fixtures", "persona-screen-oracle.txt"),
      "utf8",
    );
    let rows = 0;
    for (const line of fixture.split("\n")) {
      if (!line || line.startsWith("#")) continue;
      const [seed, width, height, availWidth, availHeight] = line
        .split(" ")
        .map(Number);
      expect(screenForSeed(seed!)).toEqual({
        width,
        height,
        availWidth,
        availHeight,
      });
      rows++;
    }
    expect(rows).toBe(10_000);
  });

  test("spot checks: known draws, including the taskbar-less variant", () => {
    // Seed 2127032035 drew 1366x768 unpinned (the seed the
    // production incoherence report was reproduced with).
    expect(screenForSeed(2127032035)).toEqual({
      width: 1366,
      height: 768,
      availWidth: 1366,
      availHeight: 728,
    });
    expect(screenForSeed(1)).toEqual({
      width: 1920,
      height: 1080,
      availWidth: 1920,
      availHeight: 1040,
    });
    // The pool's full-height variant: availHeight == height.
    expect(screenForSeed(65535)).toEqual({
      width: 1920,
      height: 1080,
      availWidth: 1920,
      availHeight: 1080,
    });
    expect(screenSizeForSeed(2127032035)).toBe("1366x768");
  });

  test("out-of-range seeds do not throw", () => {
    for (const seed of [0, -1, 2147483648, 4294967295]) {
      const screen = screenForSeed(seed);
      expect(screen.width).toBeGreaterThan(0);
      expect(screen.availWidth).toBe(screen.width);
    }
  });
});
