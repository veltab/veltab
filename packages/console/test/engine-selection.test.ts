import { describe, expect, test } from "bun:test";
import { ENGINE_IDS, engineToSend, fallbackEngine } from "../src/engine-selection";

describe("engine catalog", () => {
  test("catalog order and edition default come from the contract", () => {
    expect(ENGINE_IDS).toEqual(["chromium", "firefox"]);
    expect(fallbackEngine()).toBe("chromium");
  });
});

describe("engineToSend", () => {
  test("omits the field when the pick is the server's own default", () => {
    expect(engineToSend({ displayed: "firefox", defaultEngine: "firefox" })).toBeUndefined();
    expect(engineToSend({ displayed: "chromium", defaultEngine: "chromium" })).toBeUndefined();
  });

  test("sends a pick that differs from the server default", () => {
    expect(engineToSend({ displayed: "chromium", defaultEngine: "firefox" })).toBe("chromium");
    expect(engineToSend({ displayed: "firefox", defaultEngine: "chromium" })).toBe("firefox");
  });

  test("editions without a server default always send the displayed engine", () => {
    expect(engineToSend({ displayed: "chromium", defaultEngine: null })).toBe("chromium");
    expect(engineToSend({ displayed: "firefox", defaultEngine: null })).toBe("firefox");
  });
});
