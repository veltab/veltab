/**
 * Workbench helpers for the browser detail page (@veltab/console):
 * the event-subscription surface (the sync contract itself lives
 * in browser-shared + adapter; this module only adapts it to the
 * detail page's null-for-no-channel semantics), incremental
 * profile merging, collapsible-section persistence, and the
 * SectionCard shell every detail section renders in.
 *
 * Sync model (replaces the old 15s full reload):
 * - subscribeEvents pushes profile upserts/removals; upserts merge
 *   into the displayed profile field-by-field.
 * - A >=120s visible-only poll remains as a fallback for adapters
 *   without a subscription channel (open-source single-node).
 * - The settings form is NEVER written by either channel after
 *   hydration: background updates touch `detail` (status /
 *   controller / lease / read-only fields) only, so fields the
 *   user is editing are never overwritten by a push.
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@veltab/ui/components/ui/card";
import { cn } from "@veltab/ui/lib/utils";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import type { BrowserAdapter, BrowserProfile } from "./adapter";
import {
  FALLBACK_POLL_INTERVAL_MS,
  subscribeAccountEvents,
  type ConsoleEvent,
} from "./browser-shared";

/**
 * The event contract is owned by browser-shared (ConsoleEvent)
 * and adapter.ts (BrowserAdapter.subscribeEvents); re-exported
 * here for this module's existing consumers. The profile payload
 * is a profile summary — fields it omits keep their currently
 * displayed values (see mergeProfileEvent).
 */
export type { ConsoleEvent };

/**
 * Subscribe when the adapter offers the channel; returns the
 * unsubscribe function, or null when there is no channel (the
 * caller then relies on the fallback poll alone). A throwing
 * subscribe is treated as "no channel", never as a page error.
 * (subscribeAccountEvents alone cannot express the null case —
 * it returns a no-op unsubscribe for channel-less adapters.)
 */
export function subscribeConsoleEvents(
  adapter: BrowserAdapter,
  cb: (e: ConsoleEvent) => void,
): (() => void) | null {
  if (typeof adapter.subscribeEvents !== "function") return null;
  try {
    return subscribeAccountEvents(adapter, cb);
  } catch {
    return null;
  }
}

/** Fallback poll cadence: >=120s, visible tabs only. */
export const DETAIL_FALLBACK_POLL_MS = FALLBACK_POLL_INTERVAL_MS;

/**
 * Merge a pushed profile summary into the displayed profile.
 * Fields the event omits (undefined) keep their current values —
 * summaries do not carry detail-only fields such as the masked
 * proxy or connection endpoints — while an explicit null clears
 * (e.g. a lease that was just released).
 */
export function mergeProfileEvent(
  current: BrowserProfile,
  incoming: BrowserProfile,
): BrowserProfile {
  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as unknown as BrowserProfile;
}

export type DetailSectionId =
  | "proxy"
  | "platform"
  | "selfcheck"
  | "settings"
  | "vault"
  | "extensions"
  | "snapshots"
  | "logs"
  | "connection"
  | "status"
  | "danger";

/** Frequent sections start open; low-frequency ones start closed. */
export const DETAIL_SECTION_DEFAULT_OPEN: Record<DetailSectionId, boolean> = {
  proxy: true,
  platform: true,
  selfcheck: true,
  settings: true,
  vault: false,
  extensions: false,
  snapshots: false,
  logs: false,
  connection: false,
  status: false,
  danger: false,
};

export type DetailSectionState = Record<DetailSectionId, boolean>;

/**
 * Section open/closed state is remembered PER PROFILE (chosen
 * over a global map: an operator's layout for one browser — say,
 * logs open while debugging it — should not leak onto every other
 * browser's workbench). Stored in localStorage; any storage
 * failure falls back to the defaults.
 */
export function sectionStorageKey(profileId: string): string {
  return `veltab:detail-sections:${profileId}`;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadSectionState(
  profileId: string,
  storage: StorageLike | null = defaultStorage(),
): DetailSectionState {
  const state = { ...DETAIL_SECTION_DEFAULT_OPEN };
  if (!storage) return state;
  try {
    const raw = storage.getItem(sectionStorageKey(profileId));
    if (!raw) return state;
    const parsed = JSON.parse(raw) as Partial<Record<DetailSectionId, unknown>>;
    for (const id of Object.keys(state) as DetailSectionId[]) {
      if (typeof parsed[id] === "boolean") state[id] = parsed[id] as boolean;
    }
    return state;
  } catch {
    return state;
  }
}

export function saveSectionState(
  profileId: string,
  state: DetailSectionState,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(sectionStorageKey(profileId), JSON.stringify(state));
  } catch {
    // Private mode / quota: persistence is best-effort only.
  }
}

/**
 * One collapsible section = one card. The header is a real button
 * (keyboard reachable, aria-expanded); the body unmounts while
 * closed so heavy sections (logs, extensions) cost nothing until
 * opened — their inner components already load lazily on mount.
 */
export function SectionCard({
  id,
  title,
  icon,
  open,
  onToggle,
  expandLabel,
  collapseLabel,
  children,
  headerExtra,
}: {
  id: string;
  title: string;
  icon?: ReactNode;
  open: boolean;
  onToggle: () => void;
  expandLabel: string;
  collapseLabel: string;
  children: ReactNode;
  headerExtra?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 h-8 flex-1 justify-start gap-2 px-2 text-base font-semibold"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          aria-label={`${open ? collapseLabel : expandLabel}: ${title}`}
          onClick={onToggle}
        >
          <ChevronDown
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
              !open && "-rotate-90",
            )}
          />
          {icon}
          <CardTitle className="text-base">{title}</CardTitle>
        </Button>
        {headerExtra && <span className="shrink-0">{headerExtra}</span>}
      </CardHeader>
      {open && <CardContent id={`${id}-body`}>{children}</CardContent>}
    </Card>
  );
}
