/** Shared page header (@veltab/console): title, summary, actions. */
import { cn } from "@veltab/ui/lib/utils";
import type { ReactNode } from "react";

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
    <div className={cn("mb-5 flex flex-wrap items-center gap-3", className)}>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-semibold tracking-tight">
          {title}
        </h1>
        {sub}
      </div>
      <span className="flex-1" />
      {children && (
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      )}
    </div>
  );
}
