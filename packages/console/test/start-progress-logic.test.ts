import { describe, expect, test } from "bun:test";
import type { BrowserProfile } from "../src/adapter";
import { hasStartProgress, startProgressView, startStepIndex } from "../src/start-progress-logic";

const DISPATCHED = "2026-12-29T10:00:00.000Z";
const DISPATCHED_MS = Date.parse(DISPATCHED);

function profile(progress: BrowserProfile["startProgress"]): BrowserProfile {
  return {
    id: "prf_a",
    displayName: "a",
    state: "starting",
    controller: "unknown",
    timezone: "UTC",
    language: "en-US",
    tags: [],
    startProgress: progress,
  } as BrowserProfile;
}

function progress(
  overrides: Partial<NonNullable<BrowserProfile["startProgress"]>> = {},
): NonNullable<BrowserProfile["startProgress"]> {
  return {
    dispatchedAt: DISPATCHED,
    stage: "sidecar",
    stageAt: DISPATCHED,
    path: "snapshot",
    estimate: { lowSeconds: 8, highSeconds: 20 },
    ...overrides,
  };
}

describe("startStepIndex", () => {
  test("maps the runtime stages onto the four UI steps", () => {
    expect(startStepIndex("sidecar")).toBe(0);
    expect(startStepIndex("restore")).toBe(1);
    expect(startStepIndex("extensions")).toBe(1);
    expect(startStepIndex("browser")).toBe(2);
    expect(startStepIndex(null)).toBe(0);
    expect(startStepIndex(undefined)).toBe(0);
  });
});

describe("startProgressView", () => {
  test("counts whole elapsed seconds from dispatch", () => {
    const view = startProgressView(profile(progress({ stage: "browser" })), DISPATCHED_MS + 18_400);
    expect(view?.elapsedSeconds).toBe(18);
    expect(view?.stepIndex).toBe(2);
    expect(view?.overtime).toBe(false);
  });

  test("past the top of the range the view is overtime, still counting", () => {
    const view = startProgressView(profile(progress()), DISPATCHED_MS + 95_000);
    expect(view?.elapsedSeconds).toBe(95);
    expect(view?.overtime).toBe(true);
  });

  test("a dispatch in the future clamps to zero instead of going negative", () => {
    const view = startProgressView(profile(progress()), DISPATCHED_MS - 5_000);
    expect(view?.elapsedSeconds).toBe(0);
  });

  test("no record or an unparseable dispatch time shows nothing", () => {
    expect(startProgressView(profile(null), DISPATCHED_MS)).toBeNull();
    expect(startProgressView(profile(undefined), DISPATCHED_MS)).toBeNull();
    expect(
      startProgressView(profile(progress({ dispatchedAt: "not-a-date" })), DISPATCHED_MS),
    ).toBeNull();
    expect(startProgressView(profile(progress({ dispatchedAt: null })), DISPATCHED_MS)).toBeNull();
  });
});

describe("hasStartProgress", () => {
  test("mirrors the view's usability check", () => {
    expect(hasStartProgress(profile(progress()))).toBe(true);
    expect(hasStartProgress(profile(null))).toBe(false);
    expect(hasStartProgress(profile(progress({ dispatchedAt: "nope" })))).toBe(false);
  });
});
