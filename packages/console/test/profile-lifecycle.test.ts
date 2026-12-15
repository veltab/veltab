import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { messages } from "../src/i18n/index";

const src = (name: string) =>
  readFileSync(join(import.meta.dir, "..", "src", name), "utf8");

describe("create dialog timezone/language removal", () => {
  const dialog = src("create-browser-dialog.tsx");

  test("has no timezone/language fields or state", () => {
    expect(dialog).not.toContain("create-timezone");
    expect(dialog).not.toContain("create-language");
    expect(dialog).not.toContain("TimezoneSelect");
    expect(dialog).not.toContain("LanguageSelect");
    expect(dialog).not.toContain("setTimezone");
    expect(dialog).not.toContain("setLanguage");
  });

  test("submit always sends auto timezone/language", () => {
    expect(dialog).toContain('timezone: "auto"');
    expect(dialog).toContain('language: "auto"');
  });

  test("platform is gated on showPlatform and not disabled on nodes, screen on showScreen only", () => {
    expect(dialog).toContain(
      "const showPlatform = Boolean(caps.platformScreen || caps.platform)",
    );
    expect(dialog).toContain("const showScreen = Boolean(caps.platformScreen)");
    expect(dialog).toContain("{showPlatform && (");
    expect(dialog).toContain("{showScreen && (");
    // Node placement carries platform but never screen.
    expect(dialog).toContain("...(showPlatform ? { platform } : {})");
    expect(dialog).not.toContain('disabled={onNode}\n                          >\n                            {label}');
  });
});

describe("browser detail proxy-while-running", () => {
  const detail = src("browser-detail.tsx");

  test("form maps auto flags to the auto select value", () => {
    expect(detail).toContain(
      'timezone: profile.timezoneAuto ? "auto" : profile.timezone',
    );
    expect(detail).toContain(
      'language: profile.languageAuto ? "auto" : profile.language',
    );
  });

  test("proxy input stays editable while running when the capability is on", () => {
    expect(detail).toContain("running && !caps.proxyWhileRunning");
    expect(detail).toContain("t.proxyAppliesNextStart");
  });

  test("save & restart button is gated on running + proxyWhileRunning", () => {
    expect(detail).toContain(
      "running && caps.proxyWhileRunning && canOperate",
    );
    expect(detail).toContain("t.saveAndRestart");
    expect(detail).toContain("await adapter.stop(profileId)");
    expect(detail).toContain("await adapter.start(profileId)");
  });

  test("platform/screen participate separately", () => {
    expect(detail).toContain(
      "const showPlatform = Boolean(caps.platformScreen || caps.platform)",
    );
    expect(detail).toContain(
      "if (showPlatform && form.platform !== base.platform)",
    );
    expect(detail).toContain("if (showScreen && form.screen !== base.screen)");
  });
});

describe("new i18n keys", () => {
  test("saveAndRestart / proxyAppliesNextStart exist in all locales", () => {
    for (const locale of [
      "en",
      "zh-CN",
      "zh-TW",
      "de",
      "es",
      "ja",
      "ko",
      "ru",
    ] as const) {
      const m = messages(locale);
      expect(m.saveAndRestart.length).toBeGreaterThan(0);
      expect(m.proxyAppliesNextStart.length).toBeGreaterThan(0);
      expect(m.stopFirstHint.length).toBeGreaterThan(0);
    }
    expect(messages("en").saveAndRestart).toBe("Save & restart");
    expect(messages("en").proxyAppliesNextStart).toBe(
      "Proxy applies at the next start.",
    );
    expect(messages("zh-CN").saveAndRestart).toBe("保存并重启");
  });
});
