/**
 * Shared locale/timezone/language selects (@veltab/console).
 * Styling: components.css on the --vt-* tokens; import it once per app.
 */
import { Check, ChevronsUpDown, Globe, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  getLanguageOptions,
  getTimezoneOptions,
  type SelectOption,
} from "./locale-options";
import { LOCALE_OPTIONS, messages, type Locale } from "./i18n/index";

function SearchableDropdown({
  id,
  triggerClassName,
  value,
  onChange,
  options,
  placeholder,
  searchPlaceholder,
  emptyText,
  disabled,
}: {
  id?: string;
  triggerClassName?: string;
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
    <div ref={containerRef} className="vt-shared-select">
      <button
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
          setQuery("");
        }}
        className={`vt-shared-select-trigger ${triggerClassName ?? ""}`}
      >
        <span className="vt-shared-select-value">
          {selected ? (
            <>
              <span >{selected.label}</span>
              {selected.meta && selected.meta !== selected.label && (
                <span className="vt-shared-select-meta">
                  {selected.meta}
                </span>
              )}
            </>
          ) : value ? (
            <span className="vt-shared-select-meta">{value}</span>
          ) : (
            <span className="vt-shared-select-placeholder">{placeholder}</span>
          )}
        </span>
        <ChevronsUpDown className="vt-shared-select-icon" />
      </button>

      {open && (
        <div className="vt-shared-select-popover">
          <div className="vt-shared-select-search">
            <Search className="vt-shared-select-icon" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              
            />
          </div>
          <div className="vt-shared-select-list">
            {filtered.length === 0 ? (
              <div className="vt-shared-select-empty">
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
                    className="vt-shared-select-option" data-active={active}
                  >
                    <span className="vt-shared-select-value">
                      <Check
                        className="vt-shared-select-check"
                        data-visible={active}
                      />
                      <span >{opt.label}</span>
                    </span>
                    {opt.meta && (
                      <span className="vt-shared-select-meta">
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
  id,
  triggerClassName,
  value,
  onChange,
  locale,
  disabled,
}: {
  id?: string;
  triggerClassName?: string;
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
      id={id}
      triggerClassName={triggerClassName}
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
  id,
  triggerClassName,
  value,
  onChange,
  locale,
  disabled,
}: {
  id?: string;
  triggerClassName?: string;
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
      id={id}
      triggerClassName={triggerClassName}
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
    LOCALE_OPTIONS.find((opt) => opt.code === locale) ?? LOCALE_OPTIONS[0]!;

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
    <div ref={ref} className="vt-shared-select">
      <button
        type="button"
        className="vt-shared-locale-trigger"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Globe className="vt-shared-select-icon" /> {current.short}
      </button>
      {open && (
        <div className="vt-shared-locale-menu">
          {LOCALE_OPTIONS.map((opt) => (
            <button
              key={opt.code}
              type="button"
              onClick={() => {
                onChange(opt.code);
                setOpen(false);
              }}
              className="vt-shared-select-option" data-active={opt.code === locale}
            >
              <span>{opt.label}</span>
              {opt.code === locale && <Check className="vt-shared-select-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
