import { Check, ChevronsUpDown, Globe, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { LOCALE_OPTIONS, messages, type Locale } from "@/lib/i18n";

interface SelectOption {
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

function getTimezoneOptions(locale: Locale): SelectOption[] {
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
  const t = messages(locale);
  const autoOpt: SelectOption = {
    value: "auto",
    label: t.autoFollowExitIp,
    meta: "auto",
    searchText: `auto ${t.autoFollowExitIp}`.toLowerCase(),
  };
  return [autoOpt, ...cachedTimezones];
}

function getLanguageOptions(locale: Locale): SelectOption[] {
  let display: Intl.DisplayNames | null = null;
  let enDisplay: Intl.DisplayNames | null = null;
  try {
    display = new Intl.DisplayNames([locale], { type: "language" });
    enDisplay = new Intl.DisplayNames(["en"], { type: "language" });
  } catch {
    display = null;
  }
  const t = messages(locale);
  const autoOpt: SelectOption = {
    value: "auto",
    label: t.autoFollowExitIp,
    meta: "auto",
    searchText: `auto ${t.autoFollowExitIp}`.toLowerCase(),
  };
  const list = COMMON_LANGUAGES.map((code) => {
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
  return [autoOpt, ...list];
}

function SearchableDropdown({
  value,
  onChange,
  options,
  placeholder,
  searchPlaceholder,
  emptyText,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  options: SelectOption[];
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selected = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => opt.searchText.includes(q));
  }, [options, query]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
          setQuery("");
        }}
        className="vt-input flex w-full items-center justify-between gap-2 text-left text-xs disabled:opacity-50"
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {selected ? (
            <>
              <span className="truncate">{selected.label}</span>
              {selected.meta && selected.meta !== selected.label && (
                <span className="shrink-0 font-mono text-[11px] text-[var(--vt-text-3)]">
                  {selected.meta}
                </span>
              )}
            </>
          ) : value ? (
            <span className="truncate font-mono">{value}</span>
          ) : (
            <span className="text-[var(--vt-text-3)]">{placeholder}</span>
          )}
        </span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--vt-text-3)]" />
      </button>

      {open && (
        <div className="vt-elevated absolute left-0 right-0 top-full z-50 mt-1 min-w-[240px] overflow-hidden shadow-lg">
          <div className="flex items-center gap-1.5 border-b border-[var(--vt-border)] px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--vt-text-3)]" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--vt-text-3)]"
            />
          </div>
          <div className="max-h-56 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <div className="py-5 text-center text-xs text-[var(--vt-text-3)]">
                {emptyText}
              </div>
            ) : (
              filtered.map((opt) => {
                const active = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--vt-surface-hover)] ${
                      active ? "bg-[var(--vt-surface-hover)] font-medium" : ""
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 truncate">
                      <Check
                        className={`h-3 w-3 shrink-0 ${
                          active ? "opacity-100" : "opacity-0"
                        }`}
                      />
                      <span className="truncate">{opt.label}</span>
                    </span>
                    {opt.meta && (
                      <span className="shrink-0 font-mono text-[11px] text-[var(--vt-text-3)]">
                        {opt.meta}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function TimezoneSelect({
  value,
  onChange,
  locale,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  locale: Locale;
  disabled?: boolean;
}) {
  const options = useMemo(() => getTimezoneOptions(locale), [locale]);
  const t = messages(locale);
  return (
    <SearchableDropdown
      value={value}
      onChange={onChange}
      options={options}
      placeholder={t.selectTimezone}
      searchPlaceholder={t.searchTimezone}
      emptyText={t.noTimezoneFound}
      disabled={disabled}
    />
  );
}

export function LanguageSelect({
  value,
  onChange,
  locale,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  locale: Locale;
  disabled?: boolean;
}) {
  const options = useMemo(() => getLanguageOptions(locale), [locale]);
  const t = messages(locale);
  return (
    <SearchableDropdown
      value={value}
      onChange={onChange}
      options={options}
      placeholder={t.selectLanguage}
      searchPlaceholder={t.searchLanguage}
      emptyText={t.noLanguageFound}
      disabled={disabled}
    />
  );
}

export function LocaleSwitcher({
  locale,
  onChange,
}: {
  locale: Locale;
  onChange: (next: Locale) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current =
    LOCALE_OPTIONS.find((opt) => opt.code === locale) ?? LOCALE_OPTIONS[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className="vt-btn vt-btn-ghost h-8 px-2 text-xs"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Globe className="h-3.5 w-3.5" /> {current.short}
      </button>
      {open && (
        <div className="vt-elevated absolute right-0 top-full z-50 mt-1 w-36 p-1 shadow-lg">
          {LOCALE_OPTIONS.map((opt) => (
            <button
              key={opt.code}
              type="button"
              onClick={() => {
                onChange(opt.code);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--vt-surface-hover)] ${
                opt.code === locale ? "bg-[var(--vt-surface-hover)] font-medium" : ""
              }`}
            >
              <span>{opt.label}</span>
              {opt.code === locale && <Check className="h-3.5 w-3.5" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
