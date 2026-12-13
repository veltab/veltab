/**
 * Shared create-form controls (@veltab/console): chip tag input and
 * the collapsible advanced-settings section. Styling in
 * components.css on the --vt-* tokens.
 */
import { ChevronDown, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

export function TagInput({
  id,
  value,
  onChange,
  placeholder,
  removeLabel,
}: {
  id?: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  removeLabel?: string;
}) {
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
    <div
      className="vt-tag-input"
      onClick={() => inputRef.current?.focus()}
    >
      {value.map((tag) => (
        <span key={tag} className="vt-tag-chip">
          {tag}
          <button
            type="button"
            aria-label={`${removeLabel ?? "Remove"} ${tag}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange(value.filter((t) => t !== tag));
            }}
          >
            <X />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        id={id}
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
    </div>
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
    <div className="vt-advanced">
      <button
        type="button"
        className="vt-advanced-toggle"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{label}</span>
        <ChevronDown className="vt-advanced-chevron" data-open={open} />
      </button>
      {open && <div className="vt-advanced-body">{children}</div>}
    </div>
  );
}
