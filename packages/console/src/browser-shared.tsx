/**
 * Shared browser bits (@veltab/console): status pill with controller,
 * card meta lines, copy button, error/skeleton states, and opening a
 * remote watch/takeover window with lease heartbeat. Composed only
 * from @veltab/ui shadcn components.
 */
import { ENGINES, type EngineDefinition } from "@veltab/contract";
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { cn } from "@veltab/ui/lib/utils";
import { Bot, Check, CircleAlert, Copy, Hand, Pin } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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

export { isValidProxy } from "./proxy-uri";

/**
 * Normalize a browser engine string to a bare dotted version.
 * Sources disagree: CDP /json/version reports "Chrome/141.0.7390.0",
 * other backends store "141.0.7390.0" or "Chrome 141". Stripping the
 * engine prefix here keeps displays from rendering "Chrome Chrome/141".
 */
export function chromeVersionLabel(
  version?: string | null,
): string | null {
  if (!version) return null;
  const cleaned = version
    .trim()
    .replace(/^(?:Google\s+)?(?:Chrome|Chromium)\s*\/?\s*/i, "");
  return cleaned || null;
}

export function platformLabel(platform?: string | null): string | null {
  if (!platform) return null;
  return (
    { windows: "Windows", macos: "macOS", linux: "Linux" }[platform] ??
    platform
  );
}

/** The catalog entry for an engine id, from @veltab/contract. */
export function engineDefinition(
  engine?: string | null,
): EngineDefinition | null {
  if (!engine) return null;
  return ENGINES.find((entry) => entry.id === engine) ?? null;
}

export function engineLabel(engine?: string | null): string | null {
  return engineDefinition(engine)?.name ?? null;
}

/** Whether the engine exposes a CDP endpoint (automation uses MCP). */
export function engineSupportsCdp(engine?: string | null): boolean {
  const definition = engineDefinition(engine);
  return definition ? definition.capabilities.cdp : true;
}

/** Whether the engine exposes a Playwright (Juggler) endpoint instead of CDP. */
export function engineSupportsPlaywright(engine?: string | null): boolean {
  const definition = engineDefinition(engine);
  return definition ? definition.capabilities.playwright : false;
}

/** Whether the engine supports fake-camera passthrough. */
export function engineSupportsCamera(engine?: string | null): boolean {
  const definition = engineDefinition(engine);
  return definition ? definition.capabilities.camera : true;
}

/** Short one-line note on the engine's sign-in behavior. */
export function engineNote(
  t: Messages,
  engine?: string | null,
): string | null {
  const definition = engineDefinition(engine);
  if (!definition) return null;
  return definition.capabilities.strictSignIn
    ? t.engineNoteStrictSignIn
    : t.engineNoteNoStrictSignIn;
}

/**
 * Capability label fragments for one engine, composed from the
 * contract catalog's capability facts (ADR-0027): the wording is
 * i18n, the facts are the catalog's, so the picker can never drift
 * from the feature matrix.
 */
export function engineCapabilityLabels(
  t: Messages,
  engine?: string | null,
): string[] {
  const definition = engineDefinition(engine);
  if (!definition) return [];
  const labels: string[] = [];
  if (definition.capabilities.strictSignIn)
    labels.push(t.engineCapStrictSignIn);
  if (definition.capabilities.cdp) labels.push(t.engineCapCdp);
  if (definition.capabilities.playwright) labels.push(t.engineCapPlaywright);
  if (definition.capabilities.camera) labels.push(t.engineCapCamera);
  return labels;
}

export function controllerLabel(t: Messages, controller: string): string {
  if (controller === "human") return t.controllerHuman;
  if (controller === "automation") return t.controllerAutomation;
  if (controller === "idle") return t.controllerIdle;
  return t.controllerUnknown;
}

/** Status text: state, plus controller while running (AI / human). */
export function statusLabel(
  t: Messages,
  profile: Pick<BrowserProfile, "state" | "controller" | "lease">,
  pending?: "starting" | "stopping",
): string {
  if (profile.state === "failed") return t.failed;
  if (profile.state === "unknown") return t.stateUnknown;
  if (pending === "stopping") return t.stateStopping;
  if (profile.state === "starting" || pending === "starting") return t.starting;
  if (profile.state !== "running") return t.stopped;
  if (profile.controller === "human")
    return profile.lease?.holder
      ? t.humanHolder(profile.lease.holder)
      : t.humanControl;
  return profile.controller === "automation" ? t.aiOperating : t.running;
}

/**
 * Status pill. Lives in the card name row / list status column for
 * every state — never overlaid on the thumbnail — so its position
 * does not jump between running and stopped browsers.
 */
export function StatusPill({
  t,
  profile,
  pending,
  className,
}: {
  t: Messages;
  profile: Pick<BrowserProfile, "state" | "controller" | "lease">;
  pending?: "starting" | "stopping";
  className?: string;
}) {
  const stopping = pending === "stopping";
  const starting = profile.state === "starting" || pending === "starting";
  const failed = profile.state === "failed";
  const offline = profile.state === "unknown";
  const error = failed || offline;
  const running = profile.state === "running" && !stopping && !starting;
  const human = running && profile.controller === "human";
  const automation = running && profile.controller === "automation";
  const idleRunning = running && !human && !automation;
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-5 shrink-0 gap-1 border-transparent px-2 py-0.5 text-[11px] leading-4 font-medium",
        idleRunning && "bg-success-muted text-success-muted-foreground",
        automation && "bg-brand-muted text-brand-muted-foreground",
        human && "bg-warning-muted text-warning-muted-foreground",
        stopping && "bg-warning-muted text-warning-muted-foreground",
        starting && "bg-brand-muted text-brand-muted-foreground",
        error && "bg-destructive-muted text-destructive-muted-foreground",
        !running &&
          !human &&
          !stopping &&
          !starting &&
          !error &&
          "bg-muted text-muted-foreground",
        className,
      )}
    >
      {automation ? (
        <Bot aria-hidden className="size-3 shrink-0" />
      ) : human ? (
        <Hand aria-hidden className="size-3 shrink-0" />
      ) : error ? (
        <CircleAlert aria-hidden className="size-3 shrink-0" />
      ) : (
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            idleRunning && "bg-success",
            stopping && "animate-pulse bg-warning",
            starting && "animate-pulse bg-brand",
            !idleRunning &&
              !stopping &&
              !starting &&
              "bg-muted-foreground",
          )}
        />
      )}
      <span className="truncate">{statusLabel(t, profile, pending)}</span>
    </Badge>
  );
}

/**
 * Resident marker (pricing v3): shown wherever a profile that
 * occupies a resident slot appears — detail header, list cards,
 * list rows. Renders nothing for non-resident profiles, so
 * editions without resident slots never see it.
 */
export function ResidentPill({
  t,
  profile,
  className,
}: {
  t: Messages;
  profile: Pick<BrowserProfile, "resident">;
  className?: string;
}) {
  if (!profile.resident) return null;
  return (
    <Badge
      variant="outline"
      title={t.residentHint}
      className={cn(
        "h-5 shrink-0 gap-1 border-transparent bg-primary/10 px-1.5 text-[11px] leading-4 font-medium text-link",
        className,
      )}
    >
      <Pin className="size-3" aria-hidden />
      <span className="truncate">{t.resident}</span>
    </Badge>
  );
}

/** Quiet tag chip: hairline border on a muted wash, never solid. */
export function TagPill({ label }: { label: string }) {
  return (
    <Badge
      variant="outline"
      title={label}
      className="h-5 max-w-28 shrink-0 border-border/80 bg-muted/50 px-1.5 text-[11px] leading-4 font-normal text-muted-foreground"
    >
      <span className="truncate">{label}</span>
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
  const chrome = chromeVersionLabel(profile.chromeVersion);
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
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API may be unavailable or denied in non-secure/restricted contexts.
    }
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
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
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

/** Whether the document is currently visible (tab in foreground). */
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || !document.hidden,
  );
  useEffect(() => {
    const onChange = () => setVisible(!document.hidden);
    onChange();
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

/**
 * Poll `callback` every `intervalMs`, but only while the document
 * is visible: the timer is torn down when the tab hides (no requests
 * from background tabs) and, when the tab becomes visible again, the
 * callback fires once immediately before the interval resumes.
 */
export function useVisiblePolling(
  callback: () => void,
  intervalMs: number,
  enabled = true,
): void {
  const pageVisible = useDocumentVisible();
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const wasHiddenRef = useRef(false);
  useEffect(() => {
    if (!pageVisible) {
      wasHiddenRef.current = true;
      return;
    }
    if (!enabled || intervalMs <= 0) return;
    if (wasHiddenRef.current) {
      wasHiddenRef.current = false;
      callbackRef.current();
    }
    const timer = setInterval(() => callbackRef.current(), intervalMs);
    return () => clearInterval(timer);
  }, [enabled, pageVisible, intervalMs]);
}

export {
  openRemoteWindow,
  stopRemoteHeartbeat,
  trackRemoteHeartbeat,
} from "./remote-window";

const LIVE_INTENT_KEY_PREFIX = "veltab.liveIntent:";
const LIVE_INTENT_TTL_MS = 60_000;

/**
 * One-shot handoff from the browser list to the detail view: the
 * list records the live mode the user asked for (today only
 * "control", from the card takeover button) and the detail
 * consumes it once on mount. sessionStorage keeps it inside the
 * tab and out of the URL, which the hosts route differently.
 * Stale intents (over a minute old) are ignored.
 */
export function setLiveIntent(
  profileId: string,
  mode: "watch" | "control",
): void {
  try {
    window.sessionStorage.setItem(
      LIVE_INTENT_KEY_PREFIX + profileId,
      JSON.stringify({ mode, at: Date.now() }),
    );
  } catch {
    // Storage unavailable: the intent is a convenience only.
  }
}

export function takeLiveIntent(
  profileId: string,
): "watch" | "control" | null {
  try {
    const key = LIVE_INTENT_KEY_PREFIX + profileId;
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    window.sessionStorage.removeItem(key);
    const parsed = JSON.parse(raw) as { mode?: unknown; at?: unknown };
    if (parsed.mode !== "watch" && parsed.mode !== "control") return null;
    if (
      typeof parsed.at !== "number" ||
      Date.now() - parsed.at > LIVE_INTENT_TTL_MS
    )
      return null;
    return parsed.mode;
  } catch {
    return null;
  }
}

/**
 * One account-level console event (sync contract, owned by the
 * sync layer; list/detail consumers subscribe via
 * useAccountEvents). The payload is always the complete list
 * summary for the profile — never a field-level patch — so
 * consumers merge by id: upsert replaces the row, removed drops
 * it. Events are a hint that state changed, not a replacement for
 * the list/detail reads: consumers keep a low-frequency fallback
 * poll (see FALLBACK_POLL_INTERVAL_MS) for missed events.
 */
export type ConsoleEvent =
  | { type: "profile-upsert"; profile: BrowserProfile }
  | { type: "profile-removed"; profileId: string }
  | {
      type: "node-failover";
      nodeId: string;
      nodeName?: string | null;
      profileIds: string[];
      dataAsOf?: string | null;
    }
  | { type: "node-status"; nodeId: string; status: string };

/**
 * Fallback poll interval for consumers when the adapter has no
 * subscribeEvents (open-source single-machine backend) or the
 * event stream is down. Never poll faster than this for state
 * refresh; the event stream is the primary channel where it
 * exists.
 */
export const FALLBACK_POLL_INTERVAL_MS = 120_000;

/**
 * Subscribe to an adapter's account event stream, if it has one.
 * Returns the adapter's unsubscribe function, or a no-op
 * unsubscribe when the adapter does not implement subscribeEvents
 * (the open-source downgrade path: consumers then rely on the
 * fallback poll above, so behavior is never worse than polling
 * alone).
 */
export function subscribeAccountEvents(
  adapter: BrowserAdapter,
  onEvent: (event: ConsoleEvent) => void,
): () => void {
  if (!adapter.subscribeEvents) return () => {};
  return adapter.subscribeEvents(onEvent);
}

/**
 * React hook form of subscribeAccountEvents: subscribes for the
 * component's lifetime when the adapter implements
 * subscribeEvents, and does nothing otherwise (the consumer keeps
 * its ≥120s fallback poll). The handler is kept in a ref so a new
 * closure per render never resubscribes.
 */
export function useAccountEvents(
  adapter: BrowserAdapter,
  onEvent: (event: ConsoleEvent) => void,
): void {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;
  useEffect(() => {
    return subscribeAccountEvents(adapter, (event) =>
      handlerRef.current(event),
    );
  }, [adapter]);
}

export function formatDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}
