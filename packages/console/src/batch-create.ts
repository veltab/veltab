/**
 * Batch-create rules (@veltab/console): the logic behind the
 * create dialog's quantity stepper. Kept free of React/UI imports
 * so name expansion, the quota clamp, the stop decision and the
 * sequential run are unit-testable without rendering (same split
 * as engine-selection / placement-selection).
 */
import type { UsageSummary } from "./adapter";
import { errorReason } from "./api-error";

/** Per-batch ceiling, on every edition. */
export const BATCH_MAX_QUANTITY = 20;

/**
 * The server's profile-name ceiling (browser model MAX_NAME_RUNES).
 * A numbered name spends three characters on its "-01" suffix, so
 * a base that will be numbered has three fewer to spend.
 */
export const NAME_MAX_LENGTH = 64;
export const BATCH_BASE_MAX_LENGTH = NAME_MAX_LENGTH - 3;

/**
 * The cloud API refuses a create past the plan's included browsers
 * with this AIP-193 detail reason (HTTP 429, RESOURCE_EXHAUSTED).
 * The open-source server has no plan and never raises it.
 */
export const PLAN_LIMIT_REASON = "PROFILE_LIMIT_EXCEEDED";

/** The name of a batch item: its base, then a two-digit position. */
export function batchName(base: string, position: number): string {
  return `${base}-${String(position).padStart(2, "0")}`;
}

/** Every name a batch of this size creates, in order. */
export function batchNames(base: string, quantity: number): string[] {
  return Array.from({ length: quantity }, (_, index) =>
    batchName(base, index + 1),
  );
}

/** First and last name of a batch, for the preview under the field. */
export function batchNameRange(
  base: string,
  quantity: number,
): { first: string; last: string } {
  return { first: batchName(base, 1), last: batchName(base, quantity) };
}

/**
 * True when every numbered form of the base fits the name ceiling.
 * Counts characters the way the server does, not UTF-16 units.
 */
export function batchBaseFits(base: string): boolean {
  return [...base].length <= BATCH_BASE_MAX_LENGTH;
}

/**
 * Plan slots left, or null when the edition reports no limit
 * (self-hosted, or a usage answer without a numeric one). Never
 * negative: an account over its limit after a downgrade has none.
 */
export function remainingProfileQuota(
  usage: UsageSummary | null,
): number | null {
  if (!usage || typeof usage.profileLimit !== "number") return null;
  const remaining = usage.profileLimit - usage.profileCount;
  return Number.isFinite(remaining) ? Math.max(0, remaining) : null;
}

/**
 * The largest quantity the stepper may offer: the per-batch ceiling,
 * narrowed to the plan's remaining slots when the edition knows them.
 * Zero means the plan is full.
 */
export function effectiveMaxQuantity(usage: UsageSummary | null): number {
  const remaining = remainingProfileQuota(usage);
  return remaining === null
    ? BATCH_MAX_QUANTITY
    : Math.min(BATCH_MAX_QUANTITY, remaining);
}

/**
 * A whole-number quantity inside 1…max. The floor stays 1 even when
 * max is 0 (plan full): the stepper keeps showing the minimum while
 * submit is disabled, instead of an impossible zero.
 */
export function clampQuantity(value: number, max: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(Math.max(1, Math.trunc(value)), Math.max(1, max));
}

/** The digits typed into the quantity field; null when it holds none. */
export function parseQuantity(text: string): number | null {
  const digits = text.replace(/\D/g, "");
  return digits === "" ? null : Number(digits);
}

/** Why a batch ended before its last item. */
export type BatchStopReason = "plan-limit" | "user";

/** True when an error is the cloud's plan-limit refusal. */
export function isPlanLimitError(error: unknown): boolean {
  return errorReason(error) === PLAN_LIMIT_REASON;
}

/**
 * The decision at an item boundary, once the item has settled. The
 * plan-limit refusal ends the batch at once — every later item would
 * hit the same wall — while any other failure is recorded and the
 * batch moves on. A requested stop is honored at the first boundary
 * after it, never mid-item: an aborted create could leave a created
 * profile unaccounted for. Null keeps the batch going.
 */
export function batchStopReason(
  error: unknown | undefined,
  stopRequested: boolean,
): BatchStopReason | null {
  if (error !== undefined && isPlanLimitError(error)) return "plan-limit";
  return stopRequested ? "user" : null;
}

/**
 * The created profile's id from a create result. Both editions
 * answer with the created resource — the open-source server wraps
 * it ({ profile }), the cloud API returns it bare — so a result of
 * either shape yields its id; anything else yields null.
 */
export function createdProfileId(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null;
  const resource =
    "profile" in result
      ? (result as { profile?: unknown }).profile
      : result;
  if (typeof resource !== "object" || resource === null) return null;
  const { id } = resource as { id?: unknown };
  return typeof id === "string" && id !== "" ? id : null;
}

/** One item the server refused, with what it threw. */
export interface BatchFailure {
  name: string;
  error: unknown;
}

export interface BatchRunResult {
  /** Profiles the batch created. They are kept whatever else happened. */
  created: number;
  /** Ids of the created profiles, in creation order. */
  createdIds: string[];
  failed: BatchFailure[];
  /** Set when the batch ended before its last item. */
  stopReason: BatchStopReason | null;
  /**
   * Created while the run was still collecting ids, yet carrying
   * none: that item cannot join the batch start. The run answers by
   * starting every later item on its own, so this is 0 or 1.
   */
  notStarted: number;
}

/**
 * Create every name in order, one at a time. A failed item is
 * recorded and the run moves on, except for the plan-limit refusal
 * (see batchStopReason); `stopRequested` is read at every item
 * boundary, so a stop waits for the item in flight. With
 * `startNow`, items are created unstarted and their ids collected
 * for one batch start by the caller; an adapter whose create
 * returns no id switches the run to starting each item itself.
 */
export async function runCreateBatch(input: {
  names: string[];
  startNow: boolean;
  /** Create one profile; rejects when the server refuses it. */
  create: (name: string, startImmediately: boolean) => Promise<unknown>;
  /** True asks the run to end at the next item boundary. */
  stopRequested: () => boolean;
  /** Called as each item begins, with its 1-based position. */
  onProgress?: (position: number, total: number) => void;
}): Promise<BatchRunResult> {
  const result: BatchRunResult = {
    created: 0,
    createdIds: [],
    failed: [],
    stopReason: null,
    notStarted: 0,
  };
  let collectIds = input.startNow;
  for (const [index, name] of input.names.entries()) {
    input.onProgress?.(index + 1, input.names.length);
    const settled = await settle(() =>
      input.create(name, input.startNow && !collectIds),
    );
    let error: unknown | undefined;
    if (settled.ok) {
      result.created += 1;
      if (collectIds) {
        const id = createdProfileId(settled.value);
        if (id) result.createdIds.push(id);
        else {
          collectIds = false;
          result.notStarted = 1;
        }
      }
    } else {
      error = settled.error;
      result.failed.push({ name, error });
    }
    const stop = batchStopReason(error, input.stopRequested());
    if (stop) {
      result.stopReason = stop;
      break;
    }
  }
  return result;
}

/** A call's outcome as a value, so each item has a single exit path. */
async function settle<T>(
  run: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}
