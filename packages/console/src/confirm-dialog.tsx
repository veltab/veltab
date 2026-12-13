/**
 * Shared confirmation dialog (@veltab/console), replacing native
 * confirm() in both editions. Same props as the former Cloud
 * @veltab/ui confirm-dialog. Styling: components.css.
 */
import { useEffect } from "react";

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = true,
  busy = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;
  return (
    <div
      className="vt-shared-confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="vt-shared-confirm" role="alertdialog" aria-modal="true">
        <h2 className="vt-shared-confirm-title">{title}</h2>
        {description && (
          <p className="vt-shared-confirm-description">{description}</p>
        )}
        <div className="vt-shared-confirm-actions">
          <button
            type="button"
            className="vt-shared-btn"
            disabled={busy}
            onClick={onClose}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`vt-shared-btn ${destructive ? "vt-shared-btn-danger" : "vt-shared-btn-primary"}`}
            disabled={busy}
            autoFocus
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
