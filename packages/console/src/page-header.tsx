/** Shared page header (@veltab/console): Stitch title row, summary, actions, activity bell. */
import { cn } from "@veltab/ui/lib/utils";
import type { ReactNode } from "react";
import { ActivityCenter } from "./activity-center";

export function PageHeader({
  title,
  sub,
  children,
  className,
}: {
  title: ReactNode;
  sub?: ReactNode;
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
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h1 className="truncate text-[22px] leading-[30px] font-semibold tracking-[-0.25px]">
          {title}
        </h1>
        {sub}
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
