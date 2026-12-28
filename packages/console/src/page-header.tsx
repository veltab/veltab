/** Shared page header (@veltab/console): Stitch title row, summary, actions, activity bell. */
import { cn } from "@veltab/ui/lib/utils";
import type { ReactNode } from "react";
import { ActivityCenter } from "./activity-center";

export function PageHeader({
  title,
  sub,
  summary,
  children,
  className,
}: {
  title: ReactNode;
  sub?: ReactNode;
  /** Quiet line under the title row, built from data the page
   * already shows (e.g. instance counts by state). */
  summary?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "-mx-4 mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 sm:-mx-6 sm:px-6",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="truncate text-[30px] leading-[38px] font-[650] tracking-[-0.5px]">
            {title}
          </h1>
          {sub}
        </div>
        {summary && <p className="text-xs leading-5 text-muted-foreground">{summary}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {children && (
          <span
            aria-hidden
            className="mx-0.5 hidden h-5 w-px bg-border sm:block"
          />
        )}
        <ActivityCenter />
      </div>
    </div>
  );
}
