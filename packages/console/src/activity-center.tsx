/**
 * Activity center (@veltab/console): a header bell with a popover
 * summarizing live browser states — failed starts, human takeovers
 * and AI-controlled sessions — derived from the shared profile list
 * (no invented jobs or notification feed). Renders nothing outside
 * ConsoleApp.
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@veltab/ui/components/ui/popover";
import { cn } from "@veltab/ui/lib/utils";
import { Bell, Bot, ChevronRight, Hand, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { statusLabel } from "./browser-shared";
import { useOptionalConsoleApp } from "./console-app";

type ActivityTab = "all" | "tasks" | "notifications";
type ActivityKind = "task" | "notification";

interface ActivityEntry {
  id: string;
  kind: ActivityKind;
  tone: "error" | "warning" | "brand";
  title: string;
  body: string;
  profileId: string;
}

function formatRuntime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

export function ActivityCenter() {
  const ctx = useOptionalConsoleApp();
  const [tab, setTab] = useState<ActivityTab>("all");
  const [open, setOpen] = useState(false);
  if (!ctx) return null;
  const { t, profiles, onOpenBrowser } = ctx;
  const now = Date.now();

  const entries: ActivityEntry[] = [];
  for (const p of profiles) {
    if (p.state === "failed" || p.state === "unknown") {
      entries.push({
        id: `${p.id}:error`,
        kind: "notification",
        tone: "error",
        title: p.displayName,
        body: statusLabel(t, p),
        profileId: p.id,
      });
      continue;
    }
    if (p.state !== "running") continue;
    const started = p.startedAt ? Date.parse(p.startedAt) : NaN;
    const runtime = Number.isNaN(started)
      ? null
      : formatRuntime((now - started) / 1000);
    const where = p.region || p.proxyHost || t.direct;
    const meta = runtime ? `${where} · ${runtime}` : where;
    if (p.controller === "human") {
      entries.push({
        id: `${p.id}:human`,
        kind: "task",
        tone: "warning",
        title: p.displayName,
        body: p.lease?.holder
          ? `${t.humanTakingOver(p.lease.holder)} · ${meta}`
          : `${t.humanControl} · ${meta}`,
        profileId: p.id,
      });
    } else if (p.controller === "automation") {
      entries.push({
        id: `${p.id}:ai`,
        kind: "task",
        tone: "brand",
        title: p.displayName,
        body: `${t.aiOperating} · ${meta}`,
        profileId: p.id,
      });
    }
  }

  const tasks = entries.filter((entry) => entry.kind === "task");
  const notifications = entries.filter(
    (entry) => entry.kind === "notification",
  );
  const shown =
    tab === "tasks" ? tasks : tab === "notifications" ? notifications : entries;
  const tabs: readonly (readonly [ActivityTab, string, number])[] = [
    ["all", t.all, entries.length],
    ["tasks", t.activityTasks, tasks.length],
    ["notifications", t.activityNotifications, notifications.length],
  ];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-lg"
          aria-label={t.activityCenter}
          className="relative border-border bg-sidebar text-foreground hover:bg-muted"
        >
          <Bell className="size-[18px]" />
          {entries.length > 0 && (
            <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 font-mono text-[10px] leading-none font-medium tabular-nums text-brand-foreground">
              {entries.length > 9 ? "9+" : entries.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-[24rem] max-w-[calc(100vw-2rem)] rounded-lg p-0"
      >
        <div className="flex items-center justify-between gap-2 px-3.5 py-3">
          <p className="text-[15px] font-semibold tracking-tight">
            {t.activityCenter}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t.dismiss}
            className="text-muted-foreground"
            onClick={() => setOpen(false)}
          >
            <X />
          </Button>
        </div>
        <div
          role="tablist"
          aria-label={t.activityCenter}
          className="mx-3 grid grid-cols-3 gap-0.5 rounded-md border border-border bg-muted p-0.5"
        >
          {tabs.map(([key, label, count]) => (
            <Button
              key={key}
              type="button"
              role="tab"
              variant="ghost"
              aria-selected={tab === key}
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
              className={cn(
                "h-6 rounded-sm px-2 text-[11px] font-medium",
                tab === key
                  ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                  : "text-muted-foreground",
              )}
            >
              {label} ({count})
            </Button>
          ))}
        </div>
        <div className="max-h-80 overflow-y-auto p-3">
          {shown.length === 0 ? (
            <p className="px-2 py-8 text-center text-xs text-muted-foreground">
              {t.activityEmpty}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {shown.map((entry) => {
                const Icon =
                  entry.tone === "error"
                    ? TriangleAlert
                    : entry.tone === "warning"
                      ? Hand
                      : Bot;
                const profile = profiles.find((p) => p.id === entry.profileId);
                return (
                  <Button
                    key={entry.id}
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      if (profile) onOpenBrowser(profile);
                      setOpen(false);
                    }}
                    className="h-auto w-full justify-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-left hover:bg-sidebar"
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md",
                        entry.tone === "error" &&
                          "bg-destructive-muted text-destructive-muted-foreground",
                        entry.tone === "warning" &&
                          "bg-warning-muted text-warning-muted-foreground",
                        entry.tone === "brand" &&
                          "bg-brand-muted text-brand-muted-foreground",
                      )}
                    >
                      <Icon className="size-3.5" aria-hidden />
                    </span>
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate text-xs font-semibold">
                        {entry.title}
                      </span>
                      <span className="truncate text-[11px] font-normal text-muted-foreground">
                        {entry.body}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-brand">
                      {t.open}
                      <ChevronRight className="size-3" aria-hidden />
                    </span>
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
