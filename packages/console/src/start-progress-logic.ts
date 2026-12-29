/**
 * Pure logic for the starting-state progress display (no DOM
 * imports, so it can be unit-tested outside a browser).
 *
 * The backend reports the start pipeline's raw stages; the UI
 * shows four steps — scheduling the container, preparing the
 * environment, opening the browser, ready. The two middle
 * runtime stages (restoring data, installing extensions) are
 * both "preparing the environment" from the user's side of the
 * glass, so they share a step.
 */

import type { BrowserProfile } from "./adapter";

export type StartProgress = NonNullable<BrowserProfile["startProgress"]>;

/** UI step index (0-2) for a raw runtime stage; ready is 3. */
export function startStepIndex(stage: StartProgress["stage"] | undefined): number {
  switch (stage) {
    case "restore":
    case "extensions":
      return 1;
    case "browser":
      return 2;
    default:
      // "sidecar", or no stage reported yet: the start is still
      // being scheduled.
      return 0;
  }
}

/**
 * Whether the profile carries a usable progress record at
 * all (editions without tracking, and pre-dispatch optimistic
 * states, do not). Lets callers pick the progress display over
 * the plain label without duplicating the parse check.
 */
export function hasStartProgress(profile: BrowserProfile): boolean {
  const dispatchedAt = profile.startProgress?.dispatchedAt;
  return Boolean(
    profile.startProgress && dispatchedAt && Number.isFinite(Date.parse(dispatchedAt)),
  );
}

export interface StartProgressView {
  /** Whole seconds since the start was dispatched. */
  elapsedSeconds: number;
  /** UI step index of the current stage (0-2). */
  stepIndex: number;
  /** Elapsed has passed the top of the usual range. */
  overtime: boolean;
  estimate: StartProgress["estimate"];
}

/**
 * The view for one render of a starting profile, or null when
 * there is no usable progress to show (no record, or a
 * dispatch time that does not parse) — callers fall back to
 * the plain starting label rather than inventing numbers.
 */
export function startProgressView(
  profile: BrowserProfile,
  nowMs: number,
): StartProgressView | null {
  const progress = profile.startProgress;
  if (!progress || !progress.dispatchedAt) return null;
  const dispatchedMs = Date.parse(progress.dispatchedAt);
  if (!Number.isFinite(dispatchedMs)) return null;
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - dispatchedMs) / 1000));
  return {
    elapsedSeconds,
    stepIndex: startStepIndex(progress.stage),
    overtime: elapsedSeconds > progress.estimate.highSeconds,
    estimate: progress.estimate,
  };
}
