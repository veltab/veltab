import { describe, expect, test } from "bun:test";
import { LOCALES, messages } from "../src/i18n/index";

function checkLeafValues(val: unknown): void {
  if (typeof val === "string") {
    expect(val.trim().length).toBeGreaterThan(0);
  } else if (typeof val === "object" && val !== null) {
    for (const nested of Object.values(val)) checkLeafValues(nested);
  } else {
    expect(typeof val).toBe("function");
  }
}

describe("@veltab/console i18n parity", () => {
  const baseline = messages("en");
  const expectedKeys = Object.keys(baseline).sort();

  test("all 8 locales define the exact same keys as en", () => {
    expect(LOCALES.length).toBe(8);
    for (const locale of LOCALES) {
      const m = messages(locale);
      const keys = Object.keys(m).sort();
      expect(keys).toEqual(expectedKeys);
      for (const key of expectedKeys) {
        checkLeafValues(m[key as keyof typeof m]);
      }
      expect(m.billingResidentSlots(1, 3).length).toBeGreaterThan(0);
      expect(m.billingPackLeft("1.5", "2027-01-01").length).toBeGreaterThan(0);
      expect(m.billingPlanStripMeta(120, 1).length).toBeGreaterThan(0);
      expect(m.billingRailStripeSavedCard("Visa", "4242").length).toBeGreaterThan(0);
      expect(m.billingDailyUsageTotal("3.5").length).toBeGreaterThan(0);
    }
  });
});
