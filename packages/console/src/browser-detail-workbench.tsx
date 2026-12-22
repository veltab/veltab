/**
 * Workbench helpers for the browser detail page (@veltab/console):
 * the event-subscription surface (the sync contract itself lives
 * in browser-shared + adapter; this module only adapts it to the
 * detail page's null-for-no-channel semantics) and incremental
 * profile merging.
 *
 * Sync model (replaces the old 15s full reload):
 * - subscribeEvents pushes profile upserts/removals; upserts merge
 *   into the displayed profile field-by-field.
 * - A >=120s visible-only poll remains as a fallback for adapters
 *   without a subscription channel (open-source single-node).
 * - Editable fields keep their own local drafts, so background
 *   updates touch `detail` only and never overwrite a field the
 *   user is editing.
 */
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
