/**
 * Shared browser bits (@veltab/console): status pill with controller,
 * card meta lines, copy button, error/skeleton states, and opening a
 * remote watch/takeover window with lease heartbeat. Composed only
 * from @veltab/ui shadcn components.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { cn } from "@veltab/ui/lib/utils";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import type { BrowserAdapter, BrowserProfile } from "./adapter";
import type { Messages } from "./i18n/index";

export const SCREEN_OPTIONS = [
  "1920x1080",
  "1440x900",
  "1536x864",
  "1366x768",
  "1280x720",
  "2560x1440",
] as const;

export function screenLabel(value: string): string {
  return value.replace(/x/i, "×");
}

export function platformLabel(platform?: string | null): string | null {
  if (!platform) return null;
  return (
    { windows: "Windows", macos: "macOS", linux: "Linux" }[platform] ??
    platform
  );
}

export function backendLabel(t: Messages, backend?: string | null): string {
  return backend && backend !== "cloudflare-containers" && backend !== "containers"
    ? t.backendNode
    : t.backendCloud;
}

export function controllerLabel(t: Messages, controller: string): string {
  if (controller === "human") return t.controllerHuman;
  if (controller === "automation") return t.controllerAutomation;
  if (controller === "idle") return t.controllerIdle;
  return t.controllerUnknown;
}

/** Status pill: state, plus controller while running (AI / human). */
export function StatusPill({
  t,
  profile,
  className,
}: {
  t: Messages;
  profile: Pick<BrowserProfile, "state" | "controller" | "lease">;
  className?: string;
}) {
  const running = profile.state === "running";
  const human = running && profile.controller === "human";
  const label =
    profile.state === "starting"
      ? t.starting
      : profile.state === "failed"
        ? t.failed
        : !running
          ? t.stopped
          : human
            ? profile.lease?.holder
              ? t.humanHolder(profile.lease.holder)
              : t.humanControl
            : profile.controller === "automation"
              ? t.aiOperating
              : t.running;
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 bg-card/85 backdrop-blur",
        running &&
          !human &&
          "border-[var(--vt-status-running)]/40 text-[var(--vt-status-running)]",
        human &&
          "border-[var(--vt-status-warn)]/40 text-[var(--vt-status-warn)]",
        profile.state === "failed" &&
          "border-destructive/40 text-destructive",
        !running &&
          profile.state !== "failed" &&
          profile.state !== "starting" &&
          "text-muted-foreground",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          running && !human && "bg-[var(--vt-status-running)]",
          human && "bg-[var(--vt-status-warn)]",
          profile.state === "starting" && "animate-pulse bg-primary",
          profile.state === "failed" && "bg-destructive",
          !running &&
            profile.state !== "failed" &&
            profile.state !== "starting" &&
            "bg-muted-foreground/60",
        )}
      />
      {label}
    </Badge>
  );
}

/** Two mono meta lines from real fields only; missing data shows —. */
export function browserMeta(
  t: Messages,
  profile: BrowserProfile,
): [string, string] {
  const host = profile.proxyHost ?? (profile.hasProxy ? "—" : null);
  const line1 = profile.region
    ? `${host ?? t.direct} · ${profile.region}`
    : (host ?? t.direct);
  const chrome = profile.chromeVersion;
  const os = platformLabel(profile.platform);
  const screen = profile.screen ? screenLabel(profile.screen) : null;
  const envParts = [
    chrome ? `Chrome ${chrome.split(".")[0]}` : null,
    os,
    screen,
  ].filter(Boolean) as string[];
  const line2 =
    envParts.length >= 2
      ? envParts.join(" · ")
      : [...envParts, profile.timezone, profile.language].join(" · ");
  return [line1, line2];
}

export function CopyButton({
  t,
  value,
  link = false,
}: {
  t: Messages;
  value: string;
  link?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  if (link) {
    return (
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto shrink-0 px-0"
        onClick={copy}
      >
        {copied ? t.copied : t.copy}
      </Button>
    );
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={copy}>
      {copied ? (
        <Check className="text-[var(--vt-status-running)]" />
      ) : (
        <Copy />
      )}
      {copied ? t.copied : t.copy}
    </Button>
  );
}

export function ErrorRetry({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3">
      <p className="min-w-0 flex-1 text-sm text-destructive">{message}</p>
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}

export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-20 w-full rounded-xl" />
      ))}
    </div>
  );
}

const heartbeats = new Map<string, number>();

/**
 * Open the signed watch/takeover URL in a new window. Control mode
 * heartbeats the lease until the popup closes.
 */
export async function openRemoteWindow(
  adapter: BrowserAdapter,
  id: string,
  mode: "watch" | "control",
): Promise<void> {
  const { url } = await adapter.remoteUrl(id, mode);
  const popup = window.open(url, "_blank");
  if (mode !== "control") return;
  const existing = heartbeats.get(id);
  if (existing !== undefined) window.clearInterval(existing);
  const timer = window.setInterval(() => {
    if (popup && popup.closed) {
      window.clearInterval(timer);
      heartbeats.delete(id);
      return;
    }
    adapter.lease(id, "heartbeat").catch(() => {
      window.clearInterval(timer);
      heartbeats.delete(id);
    });
  }, 2 * 60 * 1000);
  heartbeats.set(id, timer);
}

export function formatDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}
