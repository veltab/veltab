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
    expect(engineLabel("camoucat")).toBe("Camoucat");
    expect(engineLabel("clearcote")).toBe("Clearcote");
    expect(engineLabel("adryfish")).toBe("Adryfish");
    expect(engineLabel("unknown")).toBeNull();
    expect(engineLabel(null)).toBeNull();
    expect(engineLabel(undefined)).toBeNull();
  });

  test("engineSupportsCdp rejects camoucat only", () => {
    expect(engineSupportsCdp("camoucat")).toBe(false);
    expect(engineSupportsCdp("clearcote")).toBe(true);
    expect(engineSupportsCdp("adryfish")).toBe(true);
    expect(engineSupportsCdp(null)).toBe(true);
    expect(engineSupportsCdp(undefined)).toBe(true);
  });

  test("engineSupportsCamera rejects camoucat only", () => {
    expect(engineSupportsCamera("camoucat")).toBe(false);
    expect(engineSupportsCamera("clearcote")).toBe(true);
    expect(engineSupportsCamera("adryfish")).toBe(true);
    expect(engineSupportsCamera(null)).toBe(true);
    expect(engineSupportsCamera(undefined)).toBe(true);
  });

  test("engineNote explains sign-in behavior per engine", () => {
    const en = messages("en");
    expect(engineNote(en, "camoucat")).toBe(en.engineNoteCamoucat);
    expect(engineNote(en, "clearcote")).toBe(en.engineNoteNoGoogle);
    expect(engineNote(en, "adryfish")).toBe(en.engineNoteNoGoogle);
    expect(engineNote(en, null)).toBeNull();
    expect(engineNote(en, "unknown")).toBeNull();
  });

  test("engineCapabilityLabels compose from the catalog facts", () => {
    const en = messages("en");
    expect(engineCapabilityLabels(en, "camoucat")).toEqual([
      en.engineCapStrictSignIn,
      en.engineCapPlaywright,
    ]);
    expect(engineCapabilityLabels(en, "clearcote")).toEqual([
      en.engineCapCdp,
      en.engineCapCamera,
    ]);
    expect(engineCapabilityLabels(en, "adryfish")).toEqual([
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
        "engineUnsupportedOnNode",
      ] as const) {
        expect(typeof m[key]).toBe("string");
        expect(m[key].trim().length).toBeGreaterThan(0);
      }
    }
  });

  test("every locale defines both engine notes", () => {
    for (const locale of LOCALES) {
      const m = messages(locale);
      expect(typeof m.engineNoteCamoucat).toBe("string");
      expect(m.engineNoteCamoucat.trim().length).toBeGreaterThan(0);
      expect(typeof m.engineNoteNoGoogle).toBe("string");
      expect(m.engineNoteNoGoogle.trim().length).toBeGreaterThan(0);
    }
  });
});
