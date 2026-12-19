import { Button } from "@veltab/ui/components/ui/button";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { useEffect, useState } from "react";
import { ShellSkeleton } from "@veltab/console/app-shell";
import { messages, type Locale } from "@veltab/console/i18n";

export function LazyFallback() {
  return (
    <div className="space-y-3" aria-hidden>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}

/** Skeleton blocks reserve their final size from the first paint
 * but only fade in after `delayMs`, so fast loads never flash. */
function useDelayedVisible(active: boolean, delayMs = 200): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return visible;
}

/**
 * First paint while /api/me is in flight: shared ShellSkeleton
 * (isomorphic to the real shell + list) instead of a blank page or
 * a login flash. It reserves its layout immediately but fades in
 * after 200ms, so a fast session check never flashes it; the page
 * background is already the canvas color via index.html. A failed
 * check keeps the frame and overlays the retry banner where the
 * page header would sit.
 */
export function FirstPaint({
  locale,
  error,
  onRetry,
}: {
  locale: Locale;
  error?: string;
  onRetry?: () => void;
}) {
  const t = messages(locale);
  const visible = useDelayedVisible(!error);
  return (
    <div className="relative bg-background" aria-busy={!error}>
      <span className="sr-only" role="status">
        {error ? "" : t.loading}
      </span>
      <div
        className={`transition-opacity duration-200 motion-reduce:transition-none ${
          visible || error ? "opacity-100" : "opacity-0"
        }`}
      >
        <ShellSkeleton navItems={3} cards={6} />
      </div>
      {error && (
        <div className="absolute inset-x-0 top-14 md:top-0 md:left-60">
          <div className="mx-auto w-full max-w-6xl px-4 pt-5 sm:px-6">
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
              <p className="min-w-0 flex-1 text-sm text-destructive">
                {error}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onRetry}
              >
                {t.retry}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
