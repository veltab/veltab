/**
 * Shared create-form controls (@veltab/console): chip tag input and
 * the collapsible advanced-settings section, composed from
 * @veltab/ui shadcn components. Props unchanged (locale is additive).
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
  const inputRef = useRef<HTMLInputElement>(null);

  const add = (raw: string) => {
    const parts = raw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    onChange([...value, ...parts.filter((p) => !value.includes(p))]);
    setDraft("");
  };

  return (
    <InputGroup
      className={cn(
        "h-auto min-h-9 flex-wrap gap-1.5 px-2 py-1.5",
        disabled && "pointer-events-none opacity-50",
      )}
      onClick={() => inputRef.current?.focus()}
    >
      {value.map((tag) => (
        <Badge key={tag} variant="secondary" className="gap-1 pr-1">
          {tag}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`${removeLabel ?? t.remove} ${tag}`}
            className="size-4 rounded-full p-0 hover:text-destructive"
            onClick={(e) => {
              e.stopPropagation();
              onChange(value.filter((item) => item !== tag));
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
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(draft);
          } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => add(draft)}
      />
    </InputGroup>
  );
}

export function AdvancedSection({
  label,
  children,
  defaultOpen = false,
}: {
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-lg border border-border">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        className="h-9 w-full justify-between px-3 text-[13px]"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{label}</span>
        <ChevronDown
          className={cn(
            "transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </Button>
      {open && <div className="space-y-3.5 border-t border-border p-3">{children}</div>}
    </div>
  );
}
