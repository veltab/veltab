import { describe, expect, test } from "bun:test";
import { apiErrorText, errorReason } from "../src/api-error";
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

describe("errorReason", () => {
  test("extracts machine-readable string reason", () => {
    expect(errorReason(apiError("ACTIVE_HOURS_EXCEEDED"))).toBe(
      "ACTIVE_HOURS_EXCEEDED",
    );
    expect(errorReason({ reason: "CONCURRENT_LIMIT_EXCEEDED" })).toBe(
      "CONCURRENT_LIMIT_EXCEEDED",
    );
    expect(errorReason({ reason: "RESIDENT_SLOTS_EXCEEDED" })).toBe(
      "RESIDENT_SLOTS_EXCEEDED",
    );
  });

  test("returns null for plain Error, empty reason, or non-objects", () => {
    expect(errorReason(new Error("plain"))).toBeNull();
    expect(errorReason({ reason: "" })).toBeNull();
    expect(errorReason({ reason: 123 })).toBeNull();
    expect(errorReason(null)).toBeNull();
    expect(errorReason("string")).toBeNull();
  });
});
