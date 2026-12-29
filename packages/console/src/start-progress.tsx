import { cn } from "@veltab/ui/lib/utils";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import type { BrowserProfile } from "./adapter";
import type { Messages } from "./i18n/index";
import { startProgressView } from "./start-progress-logic";

/**
 * Starting-state progress: the current stage, a locally ticking
 * elapsed count (rendered from the dispatch timestamp — the
 * timer adds no polling; stage and estimate refresh ride the
 * profile's existing polls), and the usual-duration range from
 * recent real starts. Past the top of the range the estimate
 * line gives way to a "longer than usual" note; the count keeps
 * going. No percentage, no countdown — the range is an
 * estimate, not a promise.
 */

function useNowMs(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function stageLabels(t: Messages): string[] {
  return [t.startStageProvision, t.startStagePrepare, t.startStageBrowser, t.startStageReady];
}

function EstimateLine({
  t,
  profile,
  className,
}: {
  t: Messages;
  profile: BrowserProfile;
  className?: string;
}) {
  const now = useNowMs(profile.state === "starting");
  const view = startProgressView(profile, now);
  if (!view) return null;
  return (
    <span className={cn("tabular-nums", className)}>
      {t.startElapsed(view.elapsedSeconds)}
      {" · "}
      {view.overtime
        ? t.startOvertime
        : t.startEstimate(view.estimate.lowSeconds, view.estimate.highSeconds)}
    </span>
  );
}

/** Card form: current stage over the elapsed/estimate line. */
export function StartProgressBlock({
  t,
  profile,
  compact = false,
}: {
  t: Messages;
  profile: BrowserProfile;
  compact?: boolean;
}) {
  const now = useNowMs(profile.state === "starting");
  const view = startProgressView(profile, now);
  if (!view) return null;
  const labels = stageLabels(t);
  return (
    <span
      className={cn(
        "absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center leading-tight text-muted-foreground",
        compact ? "text-[11px]" : "text-[13px]",
      )}
    >
      <span className="font-medium text-foreground">{labels[view.stepIndex]}</span>
      <span className={cn("tabular-nums", compact ? "text-[10px]" : "text-xs")}>
        {t.startElapsed(view.elapsedSeconds)}
        {" · "}
        {view.overtime
          ? t.startOvertime
          : t.startEstimate(view.estimate.lowSeconds, view.estimate.highSeconds)}
      </span>
    </span>
  );
}

/** Detail form: the stage sequence with the current step lit. */
export function StartProgressSteps({ t, profile }: { t: Messages; profile: BrowserProfile }) {
  const now = useNowMs(profile.state === "starting");
  const view = startProgressView(profile, now);
  if (!view) return null;
  const labels = stageLabels(t);
  return (
    <div className="flex flex-col items-center gap-3">
      <ol className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5">
        {labels.map((label, index) => {
          const done = index < view.stepIndex;
          const current = index === view.stepIndex;
          return (
            <li key={label} className="flex items-center gap-2">
              {index > 0 && <span aria-hidden className="h-px w-4 bg-border" />}
              <span
                className={cn(
                  "flex items-center gap-1.5 text-xs",
                  current
                    ? "font-medium text-foreground"
                    : done
                      ? "text-muted-foreground"
                      : "text-muted-foreground/60",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-full border",
                    current
                      ? "border-primary bg-primary"
                      : done
                        ? "border-success bg-success text-success-foreground"
                        : "border-border bg-transparent",
                  )}
                >
                  {done ? (
                    <Check className="size-2.5" />
                  ) : current ? (
                    <span className="size-1.5 animate-pulse rounded-full bg-primary-foreground" />
                  ) : null}
                </span>
                {label}
              </span>
            </li>
          );
        })}
      </ol>
      <EstimateLine t={t} profile={profile} className="text-xs text-muted-foreground" />
    </div>
  );
}
