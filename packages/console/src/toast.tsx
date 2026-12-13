/**
 * Shared toast (@veltab/console): useToast hook + Toast view.
 * Styling: components.css. (Cloud still uses sonner via @veltab/ui;
 * this is the shared implementation for the open-source console and
 * the migration target.)
 */
import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export type ToastSeverity = "success" | "error" | "info";
export type ToastFn = (message: string, severity?: ToastSeverity) => void;
export type ToastState = { message: string; severity: ToastSeverity } | null;

export function useToast(timeoutMs = 4000): {
  toast: ToastFn;
  toastState: ToastState;
  dismissToast: () => void;
} {
  const [toastState, setToastState] = useState<ToastState>(null);
  const toast = useCallback<ToastFn>((message, severity = "success") => {
    setToastState({ message, severity });
  }, []);
  const dismissToast = useCallback(() => setToastState(null), []);
  useEffect(() => {
    if (!toastState) return;
    const timer = setTimeout(() => setToastState(null), timeoutMs);
    return () => clearTimeout(timer);
  }, [toastState, timeoutMs]);
  return { toast, toastState, dismissToast };
}

export function Toast({
  state,
  onDismiss,
}: {
  state: ToastState;
  onDismiss: () => void;
}) {
  if (!state) return null;
  return (
    <div className="vt-shared-toast-wrap">
      <div className="vt-shared-toast" data-severity={state.severity}>
        <span>{state.message}</span>
        <button type="button" onClick={onDismiss} aria-label="Dismiss">
          <X className="vt-shared-select-check" />
        </button>
      </div>
    </div>
  );
}
