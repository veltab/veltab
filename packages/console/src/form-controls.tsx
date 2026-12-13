/**
 * Shared create-form controls (@veltab/console): chip tag input and
 * the collapsible advanced-settings section, composed from
 * @veltab/ui shadcn components. Props unchanged (locale is additive;
 * AdvancedSection summary/error/controlled-open are additive too).
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import {
  InputGroup,
  InputGroupInput,
} from "@veltab/ui/components/ui/input-group";
import { cn } from "@veltab/ui/lib/utils";
import { ChevronDown, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { messages, type Locale } from "./i18n/index";

/** Mirrors the server-side tag bounds (profile.NormalizeTags). */
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 32;

export function TagInput({
  id,
  value,
  onChange,
  placeholder,
  removeLabel,
  locale = "en",
  disabled = false,
}: {
  id?: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  removeLabel?: string;
  locale?: Locale;
  disabled?: boolean;
}) {
  const t = messages(locale);
  const [draft, setDraft] = useState("");
  const [limitHit, setLimitHit] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const add = (raw: string) => {
    const parts = raw
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const seen = new Set(value.map((tag) => tag.toLowerCase()));
    const next = [...value];
    let rejected = false;
    for (const part of parts) {
      if (seen.has(part.toLowerCase())) continue;
      if (part.length > MAX_TAG_LENGTH || next.length >= MAX_TAGS) {
        rejected = true;
        continue;
      }
      seen.add(part.toLowerCase());
      next.push(part);
    }
    setLimitHit(rejected);
    if (next.length !== value.length) onChange(next);
    // Keep an over-long draft editable instead of silently dropping it.
    setDraft(rejected && parts.length === 1 ? raw.trim() : "");
  };

  return (
    <div className="space-y-1.5">
      <InputGroup
        className={cn(
          "h-auto min-h-9 flex-wrap gap-1.5 px-2 py-1.5",
          disabled && "pointer-events-none opacity-50",
        )}
        onClick={() => inputRef.current?.focus()}
      >
        {value.map((tag) => (
          <Badge
            key={tag}
            variant="secondary"
            className="h-6 gap-0.5 rounded-full pr-1 pl-2.5 text-xs font-normal"
          >
            <span className="max-w-40 truncate">{tag}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={`${removeLabel ?? t.remove} ${tag}`}
              className="size-[18px] rounded-full p-0 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                setLimitHit(false);
                onChange(value.filter((item) => item !== tag));
                inputRef.current?.focus();
              }}
            >
              <X className="size-3" />
            </Button>
          </Badge>
        ))}
        <InputGroupInput
          ref={inputRef}
          id={id}
          disabled={disabled}
          className="h-6 min-w-24 flex-1 px-1"
          value={draft}
          placeholder={value.length === 0 ? placeholder : undefined}
          onChange={(e) => {
            const next = e.target.value;
            if (/[,，]$/.test(next)) add(next);
            else setDraft(next);
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (/[,，\n]/.test(text)) {
              e.preventDefault();
              add(`${draft}${text}`);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add(draft);
            } else if (
              e.key === "Backspace" &&
              draft === "" &&
              value.length > 0
            ) {
              setLimitHit(false);
              onChange(value.slice(0, -1));
            } else if (e.key === "Escape" && draft !== "") {
              e.stopPropagation();
              setDraft("");
              setLimitHit(false);
            }
          }}
          onBlur={() => add(draft)}
        />
      </InputGroup>
      {limitHit && (
        <p role="alert" className="text-xs text-destructive">
          {t.tagLimitHint}
        </p>
      )}
    </div>
  );
}

export function AdvancedSection({
  label,
  children,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  summary,
  error = false,
}: {
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Filled values shown muted next to the label while collapsed. */
  summary?: string;
  /** Shows a destructive dot while collapsed (invalid field inside). */
  error?: boolean;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  return (
    <div>
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        className="-mx-2 h-9 w-[calc(100%+1rem)] justify-between px-2 text-[13px] font-medium"
        onClick={() => setOpen(!open)}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0">{label}</span>
          {!open && error && (
            <span
              aria-hidden
              className="size-1.5 shrink-0 self-center rounded-full bg-destructive"
            />
          )}
          {!open && summary && (
            <span className="truncate text-xs font-normal text-muted-foreground">
              {summary}
            </span>
          )}
        </span>
        <ChevronDown
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </Button>
      {open && <div className="space-y-4 pt-2 pb-1">{children}</div>}
    </div>
  );
}
