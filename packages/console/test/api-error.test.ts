import { describe, expect, test } from "bun:test";
import { apiErrorText } from "../src/api-error";
import { messages } from "../src/i18n/index";

function apiError(reason: string, metadata?: Record<string, string>): Error {
  const error = new Error("raw backend message");
  Object.assign(error, { reason, metadata });
  return error;
}

describe("apiErrorText", () => {
  const en = messages("en");
  const zh = messages("zh-CN");

  test("RESIDENT_SLOTS_EXHAUSTED with no slots", () => {
    const error = apiError("RESIDENT_SLOTS_EXHAUSTED", { totalSlots: "0" });
    expect(apiErrorText(error, en, "fallback")).toBe(en.apiErrorResidentNone);
    expect(apiErrorText(error, zh, "fallback")).toBe(zh.apiErrorResidentNone);
  });

  test("RESIDENT_SLOTS_EXHAUSTED with total slots", () => {
    const error = apiError("RESIDENT_SLOTS_EXHAUSTED", { totalSlots: "2" });
    expect(apiErrorText(error, en, "fallback")).toContain("2");
    expect(apiErrorText(error, en, "fallback")).toBe(
      en.apiErrorResidentFull(2),
    );
    expect(apiErrorText(error, zh, "fallback")).toContain("2");
    expect(apiErrorText(error, zh, "fallback")).toBe(
      zh.apiErrorResidentFull(2),
    );
  });

  test("CONCURRENT_LIMIT_EXCEEDED includes limit", () => {
    const error = apiError("CONCURRENT_LIMIT_EXCEEDED", { limit: "1" });
    expect(apiErrorText(error, en, "fallback")).toContain("1");
    expect(apiErrorText(error, en, "fallback")).toBe(
      en.apiErrorConcurrentLimit(1),
    );
    expect(apiErrorText(error, zh, "fallback")).toContain("1");
    expect(apiErrorText(error, zh, "fallback")).toBe(
      zh.apiErrorConcurrentLimit(1),
    );
  });

  test("reason without arguments maps to localized copy", () => {
    const error = apiError("NODE_OFFLINE");
    expect(apiErrorText(error, en, "fallback")).toBe(en.apiErrorNodeOffline);
    expect(apiErrorText(error, zh, "fallback")).toBe(zh.apiErrorNodeOffline);
  });

  test("unknown reason falls back to message", () => {
    const error = apiError("SOME_UNKNOWN_REASON");
    expect(apiErrorText(error, en, "fallback")).toBe("raw backend message");
    expect(apiErrorText(error, zh, "fallback")).toBe("raw backend message");
  });

  test("plain Error falls back to message", () => {
    const error = new Error("plain failure");
    expect(apiErrorText(error, en, "fallback")).toBe("plain failure");
    expect(apiErrorText(error, zh, "fallback")).toBe("plain failure");
  });

  test("non-Error falls back to fallback argument", () => {
    expect(apiErrorText("oops", en, "fallback")).toBe("fallback");
    expect(apiErrorText(null, zh, "fallback")).toBe("fallback");
    expect(apiErrorText({ reason: 42 }, en, "fallback")).toBe("fallback");
  });
});
