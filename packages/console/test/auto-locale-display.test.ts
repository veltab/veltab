import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getLanguageOptions,
  getTimezoneOptions,
} from "../src/locale-options";

const src = (name: string) =>
  readFileSync(join(import.meta.dir, "..", "src", name), "utf8");

// Regression for the node-profile locale incident (ADR-0023): a
// stopped profile's detail page, read fresh, showed the *viewer's*
// timezone/language next to "Auto" while the profile's calibrated
// values (stored server-side and on the node agent) were different.
// The auto option must present the profile's effective value, never
// the console viewer's own environment.
describe("auto locale options carry the profile's value, not the viewer's", () => {
  const viewerTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  test("timezone auto meta is the supplied profile value", () => {
    const options = getTimezoneOptions("Auto", "America/Edmonton");
    const auto = options.find((o) => o.value === "auto");
    expect(auto?.meta).toBe("America/Edmonton");
    // The test environment's own timezone is not Edmonton; if the
    // viewer-derived value ever comes back, this fails.
    expect(viewerTimezone).not.toBe("America/Edmonton");
    expect(auto?.meta).not.toBe(viewerTimezone);
  });

  test("timezone auto has no meta when no profile value is known", () => {
    const auto = getTimezoneOptions("Auto").find((o) => o.value === "auto");
    expect(auto).toBeDefined();
    expect(auto?.meta).toBeUndefined();
  });

  test("language auto meta is the supplied profile value", () => {
    const options = getLanguageOptions("en", "Auto", "en-CA");
    const auto = options.find((o) => o.value === "auto");
    expect(auto?.meta).toBe("en-CA");
  });

  test("language auto has no meta when no profile value is known", () => {
    const auto = getLanguageOptions("en", "Auto").find(
      (o) => o.value === "auto",
    );
    expect(auto).toBeDefined();
    expect(auto?.meta).toBeUndefined();
  });

  test("locale options never derive the auto meta from the viewer", () => {
    const options = src("locale-options.ts");
    expect(options).not.toContain("resolvedOptions");
    expect(options).not.toContain("navigator.language");
  });
});

describe("stopped profile detail read (full page load, auto mode)", () => {
  // The detail rows render the auto option's meta verbatim next to
  // the "Auto" label (SearchableDropdown trigger), so the option
  // objects are the rendered surface: a stopped profile read fresh
  // must surface its stored values and nothing from the viewer.
  test("the rendered auto entries carry the stopped profile's values", () => {
    const tzAuto = getTimezoneOptions("Auto", "America/Edmonton").find(
      (o) => o.value === "auto",
    );
    const langAuto = getLanguageOptions("en", "Auto", "en-CA").find(
      (o) => o.value === "auto",
    );
    expect(tzAuto?.meta).toBe("America/Edmonton");
    expect(langAuto?.meta).toBe("en-CA");
    const viewerTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(tzAuto?.searchText).not.toContain(viewerTimezone.toLowerCase());
  });

  test("non-auto options are untouched", () => {
    const zones = getTimezoneOptions("Auto", "America/Edmonton");
    const edmonton = zones.find((o) => o.value === "America/Edmonton");
    expect(edmonton?.label).toBe("America/Edmonton");
    expect(edmonton?.meta).toMatch(/^UTC/);
  });

  test("detail rows pass the profile's actual values into the selects", () => {
    const detail = src("browser-detail.tsx");
    expect(detail.match(/autoActual=\{actual\}/g)).toHaveLength(2);
  });
});
