import { describe, expect, test } from "bun:test";
import {
  engineCapabilityLabels,
  engineLabel,
  engineNote,
  engineSupportsCamera,
  engineSupportsCdp,
} from "../src/browser-shared";
import { LOCALES, messages } from "../src/i18n/index";

describe("engine presentation helpers", () => {
  test("engineLabel maps known engines and hides unknown ones", () => {
    expect(engineLabel("chromium")).toBe("Chromium");
    expect(engineLabel("firefox")).toBe("Firefox");
    expect(engineLabel("camoucat")).toBeNull();
    expect(engineLabel("clearcote")).toBeNull();
    expect(engineLabel("adryfish")).toBeNull();
    expect(engineLabel("unknown")).toBeNull();
    expect(engineLabel(null)).toBeNull();
    expect(engineLabel(undefined)).toBeNull();
  });

  test("engineSupportsCdp: chromium yes, firefox no; unknown defaults true", () => {
    expect(engineSupportsCdp("chromium")).toBe(true);
    expect(engineSupportsCdp("firefox")).toBe(false);
    expect(engineSupportsCdp(null)).toBe(true);
    expect(engineSupportsCdp(undefined)).toBe(true);
  });

  test("engineSupportsCamera: chromium yes, firefox no; unknown defaults true", () => {
    expect(engineSupportsCamera("chromium")).toBe(true);
    expect(engineSupportsCamera("firefox")).toBe(false);
    expect(engineSupportsCamera(null)).toBe(true);
    expect(engineSupportsCamera(undefined)).toBe(true);
  });

  test("engineNote explains sign-in behavior per engine", () => {
    const en = messages("en");
    expect(engineNote(en, "firefox")).toBe(en.engineNoteStrictSignIn);
    expect(engineNote(en, "chromium")).toBe(en.engineNoteNoStrictSignIn);
    expect(engineNote(en, null)).toBeNull();
    expect(engineNote(en, "unknown")).toBeNull();
  });

  test("engineCapabilityLabels compose from the catalog facts", () => {
    const en = messages("en");
    expect(engineCapabilityLabels(en, "firefox")).toEqual([
      en.engineCapStrictSignIn,
      en.engineCapPlaywright,
    ]);
    expect(engineCapabilityLabels(en, "chromium")).toEqual([
      en.engineCapCdp,
      en.engineCapCamera,
    ]);
    expect(engineCapabilityLabels(en, null)).toEqual([]);
    expect(engineCapabilityLabels(en, "unknown")).toEqual([]);
  });

  test("every locale defines the engine choice strings", () => {
    for (const locale of LOCALES) {
      const m = messages(locale);
      for (const key of [
        "engineCapStrictSignIn",
        "engineCapCdp",
        "engineCapCamera",
        "engineDefaultBadge",
      ] as const) {
        expect(typeof m[key]).toBe("string");
        expect(m[key].trim().length).toBeGreaterThan(0);
      }
    }
  });

  test("every locale defines both engine notes", () => {
    for (const locale of LOCALES) {
      const m = messages(locale);
      expect(typeof m.engineNoteStrictSignIn).toBe("string");
      expect(m.engineNoteStrictSignIn.trim().length).toBeGreaterThan(0);
      expect(typeof m.engineNoteNoStrictSignIn).toBe("string");
      expect(m.engineNoteNoStrictSignIn.trim().length).toBeGreaterThan(0);
    }
  });
});
