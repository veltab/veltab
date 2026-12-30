/**
 * Shared locale/timezone/language selects (@veltab/console).
 * Combobox composition (shadcn popover + command, per @veltab/ui
 * rule 5) and a dropdown-menu locale switcher. Props unchanged.
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@veltab/ui/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@veltab/ui/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@veltab/ui/components/ui/popover";
import { cn } from "@veltab/ui/lib/utils";
import { Check, ChevronsUpDown, Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { getLanguageOptions, getTimezoneOptions, type SelectOption } from "./locale-options";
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
  const selected = useMemo(() => options.find((opt) => opt.value === value), [options, value]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn("h-9 w-full min-w-0 justify-between gap-2 font-normal", triggerClassName)}
        >
          {/* One truncating text unit: the label and its meta share a
              single line that ellipsizes at the right edge, and the
              chevron keeps reserved space outside that flow — the
              value can never run under the chevron or a neighbouring
              row action in a narrow rail. */}
          <span className="min-w-0 flex-1 truncate text-left">
            {selected ? (
              <>
                {selected.label}
                {selected.meta && selected.meta !== selected.label && (
                  <span className="font-mono text-xs text-muted-foreground">
                    {` ${selected.value === "auto" ? "· " : ""}${selected.meta}`}
                  </span>
                )}
              </>
            ) : value ? (
              <span className="font-mono text-xs">{value}</span>
            ) : (
              <span className="text-muted-foreground">{placeholder}</span>
            )}
          </span>
          <ChevronsUpDown className="shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((opt) => (
                <CommandItem
                  key={opt.value}
                  value={`${opt.searchText} ${opt.value}`}
                  onSelect={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn("shrink-0", opt.value === value ? "opacity-100" : "opacity-0")}
                  />
                  <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                  {opt.meta && opt.meta !== opt.label && (
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {opt.value === "auto" ? `· ${opt.meta}` : opt.meta}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function TimezoneSelect({
  id,
  triggerClassName,
  value,
  onChange,
  locale,
  disabled,
  autoActual,
}: {
  id?: string;
  triggerClassName?: string;
  value: string;
  onChange: (next: string) => void;
  locale: Locale;
  disabled?: boolean;
  /** The profile's effective timezone, shown next to the auto option. */
  autoActual?: string;
}) {
  const t = messages(locale);
  const options = useMemo(
    () => getTimezoneOptions(t.autoFollowExitIp, autoActual),
    [t.autoFollowExitIp, autoActual],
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
  autoActual,
}: {
  id?: string;
  triggerClassName?: string;
  value: string;
  onChange: (next: string) => void;
  locale: Locale;
  disabled?: boolean;
  /** The profile's effective language, shown next to the auto option. */
  autoActual?: string;
}) {
  const t = messages(locale);
  const options = useMemo(
    () => getLanguageOptions(locale, t.autoFollowExitIp, autoActual),
    [locale, t.autoFollowExitIp, autoActual],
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
  const current = LOCALE_OPTIONS.find((opt) => opt.code === locale) ?? LOCALE_OPTIONS[0]!;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          <Globe /> {current.short}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {LOCALE_OPTIONS.map((opt) => (
          <DropdownMenuItem
            key={opt.code}
            onClick={() => onChange(opt.code)}
            className="justify-between"
          >
            <span>{opt.label}</span>
            {opt.code === locale && <Check />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
