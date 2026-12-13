import { Check, ChevronsUpDown, Globe, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  getLanguageOptions,
  getTimezoneOptions,
  type SelectOption,
} from "@veltab/console/locale-options";
import { LOCALE_OPTIONS, messages, type Locale } from "@veltab/console/i18n";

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
                <span className="shrink-0 font-mono text-[11px] text-[var(--vt-text-tertiary)]">
                  {selected.meta}
                </span>
              )}
            </>
          ) : value ? (
            <span className="truncate font-mono">{value}</span>
          ) : (
            <span className="text-[var(--vt-text-tertiary)]">{placeholder}</span>
          )}
        </span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--vt-text-tertiary)]" />
      </button>

      {open && (
        <div className="vt-elevated absolute left-0 right-0 top-full z-50 mt-1 min-w-[240px] overflow-hidden shadow-lg">
          <div className="flex items-center gap-1.5 border-b border-[var(--vt-border-default)] px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--vt-text-tertiary)]" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--vt-text-tertiary)]"
            />
          </div>
          <div className="max-h-56 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <div className="py-5 text-center text-xs text-[var(--vt-text-tertiary)]">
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
                    className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--vt-bg-muted)] ${
                      active ? "bg-[var(--vt-bg-muted)] font-medium" : ""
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
                      <span className="shrink-0 font-mono text-[11px] text-[var(--vt-text-tertiary)]">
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
  const t = messages(locale);
  const options = useMemo(
    () => getTimezoneOptions(t.autoFollowExitIp),
    [t.autoFollowExitIp],
  );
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
  const t = messages(locale);
  const options = useMemo(
    () => getLanguageOptions(locale, t.autoFollowExitIp),
    [locale, t.autoFollowExitIp],
  );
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
              className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--vt-bg-muted)] ${
                opt.code === locale ? "bg-[var(--vt-bg-muted)] font-medium" : ""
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
