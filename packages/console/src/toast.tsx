/**
 * Shared toast (@veltab/console): useToast hook + Toast view, on
 * shadcn sonner. Export API unchanged from the hand-written version
 * (Cloud pages keep working): toast() fires sonner immediately,
 * toastState mirrors the last toast, and <Toast> mounts the sonner
 * Toaster once. Mount <Toast> exactly once per app.
 */
import { Toaster } from "@veltab/ui/components/ui/sonner";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast as sonnerToast } from "sonner";

export type ToastSeverity = "success" | "error" | "info";
export type ToastFn = (message: string, severity?: ToastSeverity) => void;
export type ToastState = { message: string; severity: ToastSeverity } | null;

export function useToast(timeoutMs = 4000): {
  toast: ToastFn;
  toastState: ToastState;
  dismissToast: () => void;
} {
  const [toastState, setToastState] = useState<ToastState>(null);
  const toast = useCallback<ToastFn>(
    (message, severity = "success") => {
      setToastState({ message, severity });
      const options = { duration: timeoutMs };
      if (severity === "error") sonnerToast.error(message, options);
      else if (severity === "info") sonnerToast.info(message, options);
      else sonnerToast.success(message, options);
    },
    [timeoutMs],
  );
  const dismissToast = useCallback(() => {
    setToastState(null);
    sonnerToast.dismiss();
  }, []);
  useEffect(() => {
    if (!toastState) return;
    const timer = setTimeout(() => setToastState(null), timeoutMs);
    return () => clearTimeout(timer);
  }, [toastState, timeoutMs]);
  return { toast, toastState, dismissToast };
}

// Only the first mounted <Toast> renders the Toaster, so pages that
// each render one (legacy Cloud) do not stack duplicate viewports.
let mountedToasters = 0;

export function Toast({
  theme,
}: {
  state?: ToastState;
  onDismiss?: () => void;
  /** Host theme; defaults to following the .dark class on <html>. */
  theme?: "dark" | "light";
}) {
  const [primary, setPrimary] = useState(false);
  const claimed = useRef(false);
  const [classTheme, setClassTheme] = useState<"dark" | "light">(() =>
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
      ? "dark"
      : "light",
  );
  useEffect(() => {
    if (mountedToasters === 0) {
      claimed.current = true;
      setPrimary(true);
    }
    mountedToasters += 1;
    return () => {
      mountedToasters -= 1;
    };
  }, []);
  useEffect(() => {
    if (theme) return;
    const update = () =>
      setClassTheme(
        document.documentElement.classList.contains("dark")
          ? "dark"
          : "light",
      );
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, [theme]);
  if (!primary) return null;
  return <Toaster theme={theme ?? classTheme} position="bottom-right" />;
}
