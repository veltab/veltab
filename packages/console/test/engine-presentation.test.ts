import { describe, expect, test } from "bun:test";
import type { BrowserProfile } from "../src/adapter";
import {
  browserMeta,
  engineCapabilityLabels,
  engineDetailNote,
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
    expect(engineLabel("safari")).toBeNull();
    expect(engineLabel("webkit")).toBeNull();
    expect(engineLabel("firefox-esr")).toBeNull();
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

  test("engineNote returns the per-engine picker summary", () => {
    const en = messages("en");
    expect(engineNote(en, "chromium")).toBe(en.engineSummaryChromium);
    expect(engineNote(en, "firefox")).toBe(en.engineSummaryFirefox);
    expect(engineNote(en, null)).toBeNull();
    expect(engineNote(en, "unknown")).toBeNull();
  });

  test("engineDetailNote returns the per-engine detail subcopy", () => {
    const en = messages("en");
    expect(engineDetailNote(en, "chromium")).toBe(
      en.engineDetailNoteChromium,
    );
    expect(engineDetailNote(en, "firefox")).toBe(en.engineDetailNoteFirefox);
    expect(engineDetailNote(en, null)).toBeNull();
    expect(engineDetailNote(en, "unknown")).toBeNull();
  });

  test("engineCapabilityLabels list only the differentiating facts", () => {
    const en = messages("en");
    expect(engineCapabilityLabels(en, "chromium")).toEqual([
      en.engineCapCdp,
      en.engineCapExtensions,
      en.engineCapCamera,
    ]);
    expect(engineCapabilityLabels(en, "firefox")).toEqual([
      en.engineCapGecko,
      en.engineCapPlaywright,
    ]);
    expect(engineCapabilityLabels(en, null)).toEqual([]);
    expect(engineCapabilityLabels(en, "unknown")).toEqual([]);
  });

  test("every locale defines the engine choice strings", () => {
    for (const locale of LOCALES) {
      const m = messages(locale);
      for (const key of [
        "engineCapCdp",
        "engineCapExtensions",
        "engineCapCamera",
        "engineCapGecko",
        "engineCapPlaywright",
        "engineDefaultBadge",
      ] as const) {
        expect(typeof m[key]).toBe("string");
        expect(m[key].trim().length).toBeGreaterThan(0);
      }
    }
  });

  test("browserMeta labels the version with the profile's own engine", () => {
    const en = messages("en");
    const base = {
      id: "prof-1",
      displayName: "Profile",
      state: "running",
      controller: "idle",
      timezone: "UTC",
      language: "en-US",
      tags: [],
      platform: "windows",
      screen: "1920x1080",
      chromeVersion: "141.0.7390.0",
    } as unknown as BrowserProfile;

    const [, firefoxLine] = browserMeta(en, { ...base, engine: "firefox" });
    expect(firefoxLine).toBe("Firefox 141 · Windows · 1920×1080");
    expect(firefoxLine).not.toContain("Chrome");

    const [, chromiumLine] = browserMeta(en, { ...base, engine: "chromium" });
    expect(chromiumLine).toBe("Chromium 141 · Windows · 1920×1080");

    const [, unknownLine] = browserMeta(en, { ...base, engine: null });
    expect(unknownLine).toBe("141 · Windows · 1920×1080");
  });

  test("every locale defines both engine summaries and detail notes", () => {
    for (const locale of LOCALES) {
      const m = messages(locale);
      for (const key of [
        "engineSummaryChromium",
        "engineSummaryFirefox",
        "engineDetailNoteChromium",
        "engineDetailNoteFirefox",
      ] as const) {
        expect(typeof m[key]).toBe("string");
        expect(m[key].trim().length).toBeGreaterThan(0);
      }
    }
  });
});
