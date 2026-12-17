/**
 * Clone-browser dialog (@veltab/console): prompts for the new
 * browser's name (prefilled with "<source> 2", incrementing on
 * collision), explains what is copied vs regenerated, and validates
 * non-empty / non-duplicate names before calling adapter.clone.
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { Field, FieldLabel } from "@veltab/ui/components/ui/field";
import { Input } from "@veltab/ui/components/ui/input";
import { Copy, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BrowserAdapter, BrowserProfile } from "./adapter";
import { apiErrorText } from "./api-error";
import { messages, type Locale } from "./i18n/index";
import type { ToastFn } from "./toast";

/**
 * Pick the default clone name: "<sourceName> 2", incrementing to 3,
 * 4, … whenever the candidate already exists in `takenNames`.
 */
export function nextCloneName(
  sourceName: string,
  takenNames: ReadonlySet<string>,
): string {
  const base = sourceName.trim() || sourceName;
  let suffix = 2;
  while (takenNames.has(`${base} ${suffix}`)) {
    suffix += 1;
  }
  return `${base} ${suffix}`;
}

export function CloneBrowserDialog({
  adapter,
  locale,
  source,
  open,
  toast,
  onClose,
  onCloned,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  source: BrowserProfile;
  open: boolean;
  toast?: ToastFn;
  onClose: () => void;
  onCloned?: () => Promise<void> | void;
}) {
  const t = messages(locale);
  const [name, setName] = useState(() =>
    nextCloneName(source.displayName, new Set([source.displayName.trim()])),
  );
  const [existingNames, setExistingNames] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const editedRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    editedRef.current = false;
    setBusy(false);
    setError("");
    const fallbackTaken = new Set([source.displayName.trim()].filter(Boolean));
    setExistingNames(new Set());
    setName(nextCloneName(source.displayName, fallbackTaken));

    let cancelled = false;
    adapter
      .list({ pageSize: 200 })
      .then((res) => {
        if (cancelled) return;
        const allTaken = new Set<string>(fallbackTaken);
        const activeOthers = new Set<string>();
        for (const p of res.profiles) {
          const trimmed = p.displayName.trim();
          if (!trimmed) continue;
          allTaken.add(trimmed);
          if (p.id !== source.id) activeOthers.add(trimmed);
        }
        setExistingNames(activeOthers);
        if (!editedRef.current) {
          setName(nextCloneName(source.displayName, allTaken));
        }
      })
      .catch(() => {
        if (cancelled) return;
        setExistingNames(new Set());
        if (!editedRef.current) {
          setName(nextCloneName(source.displayName, fallbackTaken));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, adapter, source.id, source.displayName]);

  const submit = async () => {
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t.cloneNameRequired);
      inputRef.current?.focus();
      return;
    }
    if (existingNames.has(trimmed)) {
      setError(t.cloneNameExists);
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await adapter.clone(source.id, trimmed);
      toast?.(t.cloned, "success");
      await onCloned?.();
      onClose();
    } catch (e) {
      setError(apiErrorText(e, t, t.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t.clone}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field className="gap-1.5">
            <FieldLabel htmlFor="clone-browser-name">{t.name}</FieldLabel>
            <Input
              id="clone-browser-name"
              ref={inputRef}
              maxLength={64}
              value={name}
              disabled={busy}
              aria-invalid={error ? true : undefined}
              onChange={(e) => {
                editedRef.current = true;
                setName(e.target.value);
                if (error) setError("");
              }}
            />
          </Field>
          <p className="text-xs text-muted-foreground">{t.cloneScopeNote}</p>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
            >
              {t.cancel}
            </Button>
            <Button type="submit" disabled={busy} aria-busy={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Copy />}
              {t.clone}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
