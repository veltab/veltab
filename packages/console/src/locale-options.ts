import type { Locale } from "./i18n/types";

export interface SelectOption {
  value: string;
  label: string;
  meta?: string;
  searchText: string;
}

const FALLBACK_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Amsterdam",
  "Europe/Madrid",
  "Europe/Rome",
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Singapore",
  "Asia/Dubai",
  "Australia/Sydney",
  "UTC",
];

// Curated BCP 47 browser locales covering major cross-border e-commerce & global markets.
const COMMON_LANGUAGES = [
  "en-US",
  "en-GB",
  "en-CA",
  "en-AU",
  "en-SG",
  "en-IN",
  "en-NZ",
  "en-IE",
  "zh-CN",
  "zh-TW",
  "zh-HK",
  "ja-JP",
  "ko-KR",
  "de-DE",
  "de-AT",
  "de-CH",
  "fr-FR",
  "fr-CA",
  "fr-CH",
  "fr-BE",
  "es-ES",
  "es-MX",
  "es-US",
  "es-AR",
  "es-CO",
  "pt-BR",
  "pt-PT",
  "it-IT",
  "nl-NL",
  "nl-BE",
  "pl-PL",
  "ru-RU",
  "uk-UA",
  "tr-TR",
  "ar-SA",
  "ar-AE",
  "he-IL",
  "hi-IN",
  "id-ID",
  "ms-MY",
  "th-TH",
  "vi-VN",
  "fil-PH",
  "sv-SE",
  "da-DK",
  "nb-NO",
  "fi-FI",
  "cs-CZ",
  "el-GR",
  "hu-HU",
  "ro-RO",
  "sk-SK",
  "bg-BG",
  "hr-HR",
  "ca-ES",
];

let cachedTimezones: SelectOption[] | null = null;

function formatUtcOffset(timeZone: string, now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "shortOffset",
    }).formatToParts(now);
    const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    if (!raw || raw === "GMT") return "UTC+00:00";
    const m = /^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(raw);
    if (!m || !m[1] || !m[2]) return raw.replace("GMT", "UTC");
    return `UTC${m[1]}${m[2].padStart(2, "0")}:${m[3] ?? "00"}`;
  } catch {
    return "";
  }
}

export function getTimezoneOptions(
  autoLabel?: string,
  autoActual?: string,
): SelectOption[] {
  if (!cachedTimezones) {
    let zones: string[];
    try {
      const intl = Intl as typeof Intl & {
        supportedValuesOf?: (key: string) => string[];
      };
      zones = intl.supportedValuesOf
        ? intl.supportedValuesOf("timeZone")
        : FALLBACK_TIMEZONES;
    } catch {
      zones = FALLBACK_TIMEZONES;
    }
    if (!zones.includes("UTC")) zones = [...zones, "UTC"];
    const now = new Date();
    cachedTimezones = zones.map((tz) => {
      const offset = formatUtcOffset(tz, now);
      const city = tz.replace(/_/g, " ");
      return {
        value: tz,
        label: tz,
        meta: offset,
        searchText: `${tz} ${city} ${offset}`.toLowerCase(),
      };
    });
  }
  if (!autoLabel) return cachedTimezones;
  // The auto option's meta is the profile's own effective value,
  // supplied by the caller (ADR-0023). It must never be derived from
  // the viewer's environment: the person reading the console is
  // usually not where the profile exits, so the viewer's timezone
  // reads as a wrong value for the profile.
  return [
    {
      value: "auto",
      label: autoLabel,
      ...(autoActual ? { meta: autoActual } : {}),
      searchText: `auto ${autoLabel} ${autoActual ?? ""}`.toLowerCase(),
    },
    ...cachedTimezones,
  ];
}

const languageCache = new Map<string, SelectOption[]>();

export function getLanguageOptions(
  uiLocale: Locale,
  autoLabel?: string,
  autoActual?: string,
): SelectOption[] {
  let base = languageCache.get(uiLocale);
  if (!base) {
    let display: Intl.DisplayNames | null = null;
    let enDisplay: Intl.DisplayNames | null = null;
    try {
      display = new Intl.DisplayNames([uiLocale], { type: "language" });
      enDisplay = new Intl.DisplayNames(["en"], { type: "language" });
    } catch {
      display = null;
    }
    base = COMMON_LANGUAGES.map((code) => {
      let localized = code;
      let english = code;
      try {
        localized = display?.of(code) ?? code;
        english = enDisplay?.of(code) ?? code;
      } catch {
        // Keep code as fallback.
      }
      return {
        value: code,
        label: localized,
        meta: code,
        searchText: `${code} ${localized} ${english}`.toLowerCase(),
      };
    });
    languageCache.set(uiLocale, base);
  }
  if (!autoLabel) return base;
  // Same rule as the timezone options (ADR-0023): the auto option
  // shows the profile's effective language, never the browser
  // language of whoever is viewing the console.
  return [
    {
      value: "auto",
      label: autoLabel,
      ...(autoActual ? { meta: autoActual } : {}),
      searchText: `auto ${autoLabel} ${autoActual ?? ""}`.toLowerCase(),
    },
    ...base,
  ];
}
