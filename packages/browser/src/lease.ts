/**
 * The watch/control model, as pure state transitions plus an
 * optional in-memory manager.
 *
 * Humans mostly watch while AI operates: watch mode is a view-only
 * stream that never disturbs automation. Control mode holds a
 * lease that drops CDP connections and pauses MCP page operations
 * until released or expired.
 *
 * A lease holder is one of two kinds (ADR-0044): a human, or an
 * operator (the built-in challenge-handling agent). Operator
 * leases are short and heartbeat-renewed, never displace anyone,
 * and are revoked the moment a human takes control.
 *
 * The state objects here are plain data so editions can persist
 * them (the cloud keeps per-profile lease state in its Durable
 * Object storage); the in-memory `LeaseManager` is the self-hosted
 * convenience wrapper. Ported from the Go agent (internal/lease),
 * watcher semantics mirrored with the cloud implementation.
 */

import { DEFAULTS } from "@veltab/contract";

/** Who currently drives a profile. */
export type Controller = "idle" | "automation" | "human";

/** The kind of a lease holder (ADR-0044). */
export type HolderKind = "human" | "operator";

/**
 * Operator lease lifetime: 2 minutes. The operator heartbeats far
 * more often than this (OPERATOR_HEARTBEAT_MS), so the TTL only
 * bounds how long a dead operator can block a profile.
 */
export const OPERATOR_LEASE_TTL_MS = 2 * 60 * 1000;

/**
 * Expected operator heartbeat cadence: one beat every 20s while
 * the operator works, so the 2-minute TTL tolerates five missed
 * beats before the lease lapses.
 */
export const OPERATOR_HEARTBEAT_MS = 20 * 1000;

/** Lease lifetime for a holder kind; operator leases ignore leaseMinutes. */
export function leaseTtlMs(kind: HolderKind, leaseMinutes?: number): number {
  if (kind === "operator") return OPERATOR_LEASE_TTL_MS;
  return (leaseMinutes ?? DEFAULTS.leaseMinutes) * 60_000;
}

/** Persistable lease/presence state for one profile. */
export interface LeaseEntryState {
  holder: string;
  /**
   * Kind of the current holder. Optional because states stored
   * before ADR-0044 have no field; holderKindOfEntry() reads a
   * missing field as "human".
   */
  holderKind?: HolderKind;
  /** Epoch ms when the current lease expires; 0 = none. */
  expiresAt: number;
  /** Connection-tracked viewers (open KasmVNC streams). */
  viewers: number;
  /** Open CDP connections (automation presence). */
  cdpConns: number;
  /** Heartbeat-keyed watchers -> expiry epoch ms. */
  watchers: Record<string, number>;
  /** Epoch ms of the last MCP/CDP automation activity. */
  lastAutomationAt: number;
  /** Epoch ms of the last user-visible activity (idle auto-stop). */
  lastActivityAt: number;
}

export function emptyLeaseEntry(now: number): LeaseEntryState {
  return {
    holder: "",
    holderKind: "human",
    expiresAt: 0,
    viewers: 0,
    cdpConns: 0,
    watchers: {},
    lastAutomationAt: 0,
    lastActivityAt: now,
  };
}

/** The kind of an entry's holder; a missing field reads as "human". */
export function holderKindOfEntry(entry: LeaseEntryState): HolderKind {
  return entry.holderKind ?? "human";
}

/** The presence snapshot the wire carries for one profile. */
export interface LeaseSnapshot {
  controller: Controller;
  holder?: string;
  /** Kind of the active holder, when a lease is held (ADR-0044). */
  holderKind?: HolderKind;
  /** Epoch ms when the current lease expires. */
  expiresAt?: number;
  heldBySelf?: boolean;
  viewers: number;
  cdpConnections: number;
}

/**
 * How long a watch heartbeat keeps a watcher registered. The
 * console heartbeats every 60s in watch mode, so 90s tolerates one
 * missed beat before the watcher drops out of the count.
 */
export const WATCHER_TTL_MS = 90_000;

/** Prune expired watchers; returns the live count. */
export function pruneWatchers(entry: LeaseEntryState, now: number): number {
  for (const watcher of Object.keys(entry.watchers)) {
    const expires = entry.watchers[watcher]!;
    if (now >= expires) delete entry.watchers[watcher];
  }
  return Object.keys(entry.watchers).length;
}

export interface AcquireResult {
  entry: LeaseEntryState;
  /** Holder now on the lease; the previous holder when refused. */
  holder: string;
  acquired: boolean;
  /** True when this acquire revoked an active operator lease. */
  preemptedOperator: boolean;
}

/** The lease occupancy an acquire decision is made against. */
export interface LeaseOccupancy {
  holder: string;
  holderKind: HolderKind;
  /** Epoch ms when the current lease expires; 0 = none. */
  expiresAt: number;
}

export interface AcquireDecision {
  allowed: boolean;
  /** True when an active operator lease is revoked by a human. */
  preemptedOperator: boolean;
}

/**
 * The mutual-exclusion / preemption rules (ADR-0044), shared by
 * both lease state shapes:
 *
 * - A free or expired lease, and the current holder itself,
 *   always acquire (a renewal).
 * - An operator never displaces anyone: not a human, not another
 *   operator, and the force flag does not change that.
 * - A human preempts an active operator lease unconditionally —
 *   no force flag needed; the operator lease is revoked.
 * - Human over human keeps the pre-ADR-0044 rule: refused unless
 *   `force`.
 */
export function acquireDecision(
  current: LeaseOccupancy,
  input: { holder: string; kind: HolderKind; force: boolean; now: number },
): AcquireDecision {
  const active = current.holder !== "" && input.now < current.expiresAt;
  if (!active || current.holder === input.holder) {
    return { allowed: true, preemptedOperator: false };
  }
  if (input.kind === "operator") {
    return { allowed: false, preemptedOperator: false };
  }
  if (current.holderKind === "operator") {
    return { allowed: true, preemptedOperator: true };
  }
  return { allowed: input.force, preemptedOperator: false };
}

/**
 * Attempt to take the control lease for a holder of `kind`
 * (default "human"). An active lease held by someone else is
 * refused per acquireDecision().
 */
export function tryAcquire(
  entry: LeaseEntryState,
  input: {
    holder: string;
    force: boolean;
    now: number;
    leaseMinutes?: number;
    kind?: HolderKind;
  },
): AcquireResult {
  const kind = input.kind ?? "human";
  const decision = acquireDecision(
    {
      holder: entry.holder,
      holderKind: holderKindOfEntry(entry),
      expiresAt: entry.expiresAt,
    },
    { holder: input.holder, kind, force: input.force, now: input.now },
  );
  if (!decision.allowed) {
    return {
      entry,
      holder: entry.holder,
      acquired: false,
      preemptedOperator: false,
    };
  }
  return {
    entry: {
      ...entry,
      holder: input.holder,
      holderKind: kind,
      expiresAt: input.now + leaseTtlMs(kind, input.leaseMinutes),
      lastActivityAt: input.now,
    },
    holder: input.holder,
    acquired: true,
    preemptedOperator: decision.preemptedOperator,
  };
}

/** Extend the lease when the holder matches; no-op otherwise. */
export function heartbeatLease(
  entry: LeaseEntryState,
  input: { holder: string; now: number; leaseMinutes?: number },
): LeaseEntryState {
  if (entry.holder !== input.holder) return entry;
  const ttl = leaseTtlMs(holderKindOfEntry(entry), input.leaseMinutes);
  return { ...entry, expiresAt: input.now + ttl };
}

/** Drop the lease when the holder matches or force is set. */
export function releaseLease(
  entry: LeaseEntryState,
  input: { holder: string; force: boolean },
): LeaseEntryState {
  if (!input.force && entry.holder !== input.holder) return entry;
  return { ...entry, holder: "", expiresAt: 0 };
}

/** The active holder, or "" when none/expired. */
export function humanLease(entry: LeaseEntryState, now: number): string {
  if (entry.holder !== "" && now < entry.expiresAt) return entry.holder;
  return "";
}

/** Register or refresh a watch heartbeat (watcher-id keyed). */
export function watchHeartbeat(
  entry: LeaseEntryState,
  input: { watcher: string; now: number },
): LeaseEntryState {
  const watcher = input.watcher === "" ? "anonymous" : input.watcher;
  return {
    ...entry,
    watchers: {
      ...entry.watchers,
      [watcher]: input.now + WATCHER_TTL_MS,
    },
    lastActivityAt: input.now,
  };
}

function addCount(entry: LeaseEntryState, key: "viewers" | "cdpConns", delta: number, now: number): LeaseEntryState {
  const next = Math.max(0, entry[key] + delta);
  return {
    ...entry,
    [key]: next,
    lastActivityAt: key === "viewers" ? now : entry.lastActivityAt,
    lastAutomationAt: key === "cdpConns" ? now : entry.lastAutomationAt,
  };
}

export function viewerJoined(entry: LeaseEntryState, now: number): LeaseEntryState {
  return addCount(entry, "viewers", 1, now);
}
export function viewerLeft(entry: LeaseEntryState, now: number): LeaseEntryState {
  return addCount(entry, "viewers", -1, now);
}
export function cdpJoined(entry: LeaseEntryState, now: number): LeaseEntryState {
  return addCount(entry, "cdpConns", 1, now);
}
export function cdpLeft(entry: LeaseEntryState, now: number): LeaseEntryState {
  return addCount(entry, "cdpConns", -1, now);
}

/** Record MCP/CDP automation activity. */
export function automationSeen(entry: LeaseEntryState, now: number): LeaseEntryState {
  return { ...entry, lastAutomationAt: now, lastActivityAt: now };
}

/** Record user-visible activity for idle auto-stop. */
export function touchActivity(entry: LeaseEntryState, now: number): LeaseEntryState {
  return { ...entry, lastActivityAt: now };
}

/** The presence snapshot for one profile. */
export function leaseSnapshot(entry: LeaseEntryState, now: number): LeaseSnapshot {
  const holder = entry.holder !== "" && now < entry.expiresAt ? entry.holder : "";
  const viewers = entry.viewers + pruneWatchers(entry, now);
  const snapshot: LeaseSnapshot = {
    controller: "idle",
    viewers,
    cdpConnections: entry.cdpConns,
  };
  if (holder !== "") {
    snapshot.controller = "human";
    snapshot.holder = holder;
    snapshot.holderKind = holderKindOfEntry(entry);
    snapshot.expiresAt = entry.expiresAt;
  } else if (entry.cdpConns > 0 || now - entry.lastAutomationAt < 60_000) {
    snapshot.controller = "automation";
  }
  return snapshot;
}

/**
 * In-memory manager over the pure transitions, mirroring the Go
 * agent's `lease.Manager`. `onHumanAcquire` lets the server drop
 * automation connections when a human takes control;
 * `onOperatorPreempted` lets it stop the operator's work when a
 * human acquire revokes the operator's lease (ADR-0044).
 */
export class LeaseManager {
  readonly entries = new Map<string, LeaseEntryState>();
  onHumanAcquire: ((profileId: string) => void) | null = null;
  onOperatorPreempted: ((profileId: string) => void) | null = null;

  private entryFor(id: string): LeaseEntryState {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = emptyLeaseEntry(Date.now());
      this.entries.set(id, entry);
    }
    return entry;
  }

  acquire(id: string, holder: string, force = true): void {
    void this.tryAcquire(id, holder, force);
  }

  tryAcquire(id: string, holder: string, force: boolean): { holder: string; acquired: boolean } {
    const result = tryAcquire(this.entryFor(id), {
      holder,
      force,
      now: Date.now(),
    });
    this.entries.set(id, result.entry);
    if (result.acquired) {
      this.onHumanAcquire?.(id);
      if (result.preemptedOperator) this.onOperatorPreempted?.(id);
    }
    return { holder: result.holder, acquired: result.acquired };
  }

  /**
   * Take the operator lease (ADR-0044). Never forced: an active
   * lease of either kind held by someone else refuses the
   * operator, with the current holder reported back.
   */
  tryAcquireOperator(
    id: string,
    holder: string,
  ): { holder: string; acquired: boolean } {
    const result = tryAcquire(this.entryFor(id), {
      holder,
      force: false,
      now: Date.now(),
      kind: "operator",
    });
    this.entries.set(id, result.entry);
    return { holder: result.holder, acquired: result.acquired };
  }

  heartbeat(id: string, holder: string): void {
    this.entries.set(
      id,
      heartbeatLease(this.entryFor(id), { holder, now: Date.now() }),
    );
  }

  release(id: string, holder: string, force: boolean): void {
    this.entries.set(
      id,
      releaseLease(this.entryFor(id), { holder, force }),
    );
  }

  humanLease(id: string): string {
    return humanLease(this.entryFor(id), Date.now());
  }

  touch(id: string): void {
    this.entries.set(id, touchActivity(this.entryFor(id), Date.now()));
  }

  automationSeen(id: string): void {
    this.entries.set(id, automationSeen(this.entryFor(id), Date.now()));
  }

  watch(id: string, watcher: string): void {
    this.entries.set(
      id,
      watchHeartbeat(this.entryFor(id), { watcher, now: Date.now() }),
    );
  }

  viewerJoined(id: string): void {
    this.entries.set(id, viewerJoined(this.entryFor(id), Date.now()));
  }
  viewerLeft(id: string): void {
    this.entries.set(id, viewerLeft(this.entryFor(id), Date.now()));
  }
  cdpJoined(id: string): void {
    this.entries.set(id, cdpJoined(this.entryFor(id), Date.now()));
  }
  cdpLeft(id: string): void {
    this.entries.set(id, cdpLeft(this.entryFor(id), Date.now()));
  }

  state(id: string): LeaseSnapshot {
    return leaseSnapshot(this.entryFor(id), Date.now());
  }

  delete(id: string): void {
    this.entries.delete(id);
  }
}

/**
 * Cloud/DO lease + idle policy + platform restart helpers (shared
 * with the cloud ProfileContainer; kept in the same pure module so
 * watch/control semantics cannot drift between editions).
 */
/**
 * Watch/control lease semantics, aligned with the open-source
 * edition: watching never disturbs automation; taking control
 * acquires a 10-minute human lease (heartbeat-renewed) that blocks
 * new CDP connections until release or expiry.
 */
export const LEASE_TTL_MS = DEFAULTS.leaseMinutes * 60 * 1000;
export const AUTOMATION_ACTIVE_MS = 60 * 1000;
/**
 * Watcher liveness window. Deliberately NOT AUTOMATION_ACTIVE_MS:
 * the console heartbeats watchers every 20s, and a 60s window
 * raced the old 60s beat so the viewer count flapped to 0
 * between beats while the stream was live. 90s matches the
 * open-source edition's WatcherTTL (parity: both editions report
 * the same count for the same client behavior). Metering spans
 * are measured first-heartbeat -> last-heartbeat, so widening
 * the liveness window only delays settlement of a dead watcher
 * (by at most the extra 30s); it never inflates a span.
 */

export interface LeaseState {
  holder: string | null;
  /**
   * Kind of the current holder (ADR-0044). Optional because
   * states stored before it landed have no field; holderKindOf()
   * reads a missing field as "human".
   */
  holderKind?: HolderKind;
  expiresAt: number;
  /**
   * When the current holder acquired the lease, epoch ms. Optional
   * because states stored before metering landed have no field;
   * holderSinceOf() back-derives it from expiresAt - TTL then.
   */
  holderSince?: number;
  /** True once this lease's takeover minutes were emitted (ADR-0016). */
  takeoverEmitted?: boolean;
  /** Last CDP/automation activity, epoch ms. */
  automationAt: number;
  /** Watcher id -> last heartbeat epoch ms. */
  watchers: Record<string, number>;
  /** Watcher id -> first heartbeat epoch ms (watch-minute metering). */
  watcherSince?: Record<string, number>;
}

export function emptyLease(): LeaseState {
  return {
    holder: null,
    holderKind: "human",
    expiresAt: 0,
    automationAt: 0,
    watchers: {},
    watcherSince: {},
  };
}

/** The kind of a state's holder; a missing field reads as "human". */
export function holderKindOf(state: LeaseState): HolderKind {
  return state.holderKind ?? "human";
}

/**
 * Lease start for metering. Legacy stored states lack holderSince;
 * the acquire time is then expiresAt - TTL (heartbeats since then
 * only ever pushed expiresAt forward, so this is a lower bound —
 * the safe direction for a usage signal).
 */
export function holderSinceOf(state: LeaseState): number {
  if (!state.holder) return 0;
  if (state.holderSince) return state.holderSince;
  return Math.max(0, state.expiresAt - LEASE_TTL_MS);
}

/**
 * Takeover minutes owed for the current lease at `endMs`: the
 * holder's span capped at the lease expiry (a holder who stopped
 * heartbeating stopped controlling at expiresAt, not whenever the
 * expiry was noticed). Zero when there is no holder.
 */
export function takeoverMinutes(state: LeaseState, endMs: number): number {
  if (!state.holder) return 0;
  const start = holderSinceOf(state);
  const end = Math.min(endMs, state.expiresAt);
  return Math.max(0, (end - start) / 60_000);
}

/** Mark the current lease's takeover minutes as emitted (emit once). */
export function markTakeoverEmitted(state: LeaseState): LeaseState {
  return { ...state, takeoverEmitted: true };
}

export function activeHolder(state: LeaseState, now: number): string | null {
  return state.holder && state.expiresAt > now ? state.holder : null;
}


export function controller(state: LeaseState, now: number): Controller {
  if (activeHolder(state, now)) return "human";
  if (now - state.automationAt < AUTOMATION_ACTIVE_MS) return "automation";
  return "idle";
}

/**
 * Acquire the lease for a holder of `kind`, under the same
 * acquireDecision() rules as the self-hosted shape (ADR-0044).
 * The cloud acquire path has no force flag, so a human takes an
 * operator's lease by preemption and every other held lease
 * refuses. A continuing holder keeps the original holderSince
 * (and its emitted flag); a fresh lease — including a preemption —
 * starts a new metering span.
 */
export function acquireWithKind(
  state: LeaseState,
  holder: string,
  kind: HolderKind,
  now: number,
): { ok: boolean; state: LeaseState; preemptedOperator: boolean } {
  const current = activeHolder(state, now);
  if (current && current !== holder) {
    const decision = acquireDecision(
      {
        holder: current,
        holderKind: holderKindOf(state),
        expiresAt: state.expiresAt,
      },
      { holder, kind, force: false, now },
    );
    if (!decision.allowed) {
      return { ok: false, state, preemptedOperator: false };
    }
    return {
      ok: true,
      preemptedOperator: decision.preemptedOperator,
      state: {
        ...state,
        holder,
        holderKind: kind,
        expiresAt: now + leaseTtlMs(kind),
        holderSince: now,
        takeoverEmitted: false,
      },
    };
  }
  const continuing = current === holder;
  return {
    ok: true,
    preemptedOperator: false,
    state: {
      ...state,
      holder,
      holderKind: kind,
      expiresAt: now + leaseTtlMs(kind),
      holderSince: continuing ? holderSinceOf(state) : now,
      takeoverEmitted: continuing ? state.takeoverEmitted : false,
    },
  };
}

export function acquire(
  state: LeaseState,
  holder: string,
  now: number,
): { ok: boolean; state: LeaseState } {
  const { ok, state: next } = acquireWithKind(state, holder, "human", now);
  return { ok, state: next };
}

export function heartbeat(
  state: LeaseState,
  holder: string,
  now: number,
): { ok: boolean; state: LeaseState } {
  if (activeHolder(state, now) !== holder) return { ok: false, state };
  return {
    ok: true,
    state: {
      ...state,
      expiresAt: now + leaseTtlMs(holderKindOf(state)),
      holderSince: holderSinceOf(state),
    },
  };
}

/**
 * Release the lease. Only the holder may release, unless `force`
 * (signed-in account admin, open-source admin release parity);
 * the API layer decides force, identically for both backends.
 */
export function release(
  state: LeaseState,
  holder: string,
  now: number,
  force = false,
): LeaseState {
  if (!force && activeHolder(state, now) !== holder) return state;
  return { ...state, holder: null, expiresAt: 0 };
}

export function watch(
  state: LeaseState,
  watcher: string,
  now: number,
): LeaseState {
  const watchers = { ...state.watchers, [watcher]: now };
  const watcherSince = { ...(state.watcherSince ?? {}) };
  // First heartbeat of a watch session starts its metering span;
  // later heartbeats only refresh the liveness timestamp.
  if (!(watcher in watcherSince) || !(watcher in state.watchers)) {
    watcherSince[watcher] = now;
  }
  for (const [id, at] of Object.entries(watchers)) {
    if (now - at > WATCHER_TTL_MS) {
      delete watchers[id];
      delete watcherSince[id];
    }
  }
  return { ...state, watchers, watcherSince };
}

export interface ExpiredWatcher {
  watcher: string;
  /** Minutes from first heartbeat to last heartbeat. */
  minutes: number;
}

/**
 * Watchers whose heartbeat went stale, with the watch minutes each
 * accumulated. Pure: the caller emits the minutes and applies
 * pruneExpiredWatchers, so a watch span is metered exactly once
 * (pruning removes the watcher, so it can never be listed again).
 */
export function expiredWatchers(
  state: LeaseState,
  now: number,
): ExpiredWatcher[] {
  const expired: ExpiredWatcher[] = [];
  for (const [id, at] of Object.entries(state.watchers)) {
    if (now - at <= WATCHER_TTL_MS) continue;
    const since = state.watcherSince?.[id] ?? at;
    expired.push({ watcher: id, minutes: Math.max(0, (at - since) / 60_000) });
  }
  return expired;
}

/** Drop the watchers expiredWatchers() reported (and their spans). */
export function pruneExpiredWatchers(
  state: LeaseState,
  now: number,
): LeaseState {
  const watchers = { ...state.watchers };
  const watcherSince = { ...(state.watcherSince ?? {}) };
  for (const { watcher } of expiredWatchers(state, now)) {
    delete watchers[watcher];
    delete watcherSince[watcher];
  }
  return { ...state, watchers, watcherSince };
}

export function viewerCount(state: LeaseState, now: number): number {
  return Object.values(state.watchers).filter(
    (at) => now - at <= WATCHER_TTL_MS,
  ).length;
}

/**
 * Public holder class for a lease holder id (`user:<id>` /
 * `key:<id>`). Holder ids stay private; rejection messages and
 * lease views name only the class (contract: holder class, not
 * the holder).
 */
export function holderClass(holder: string): "user" | "apiKey" {
  return holder.startsWith("key:") ? "apiKey" : "user";
}

/** Lease rejection message naming only the holder class. */
export function leaseHeldMessage(holder: string): string {
  return `human lease active (holder: ${holderClass(holder)})`;
}

// -- idle policy (profile DO alarm) --------------------------------
// Pure so the DO's stop decisions are unit-testable without a
// container. Two regimes (ADR-0016): a positive idleStopMinutes is
// the user's own idle auto-stop (grace); zero disables it, and then
// the plan's idleCapMinutes is the platform's hard ceiling on how
// long an untouched container may stay awake.

export interface IdlePolicy {
  idleStopMinutes?: number | null;
  idleCapMinutes?: number | null;
  /**
   * Resident profile (pricing v3, ADR-0027): idle auto-stop is
   * disabled and the plan idle cap does not apply — a resident
   * container may run 24/7. This only exempts the *idle* rules;
   * ADR-0026 platform-loss recovery is untouched (a resident
   * container the platform kills is still restarted, never
   * settled as an idle stop).
   */
  resident?: boolean | null;
}

/** Platform default idle auto-stop: 30 minutes. */
export const DEFAULT_IDLE_GRACE_MS = 30 * 60 * 1000;
/** Idle cap when the start config carries none: 24 hours. */
export const DEFAULT_IDLE_CAP_MINUTES = 1440;

/** Effective idle grace in ms; 0 means the user disabled idle-stop. */
export function idleGraceMsFor(policy?: IdlePolicy | null): number {
  if (policy?.resident) return 0;
  const minutes = policy?.idleStopMinutes;
  if (minutes === undefined || minutes === null) return DEFAULT_IDLE_GRACE_MS;
  return minutes * 60 * 1000;
}

/** Effective idle cap in ms (only consulted when grace is 0). */
export function idleCapMsFor(policy?: IdlePolicy | null): number {
  const minutes = policy?.idleCapMinutes;
  const effective =
    minutes === undefined || minutes === null || minutes <= 0
      ? DEFAULT_IDLE_CAP_MINUTES
      : minutes;
  return effective * 60 * 1000;
}

export interface IdleCapInputs {
  idleMs: number;
  activeHuman: boolean;
  hasViewers: boolean;
  hasCdp: boolean;
}

/**
 * Whether the idle cap forces a stop: only in the grace<=0 regime,
 * only with nobody holding/watching/connected, and only once the
 * profile has been idle at least the cap.
 */
export function idleCapExceeded(
  policy: IdlePolicy | null | undefined,
  inputs: IdleCapInputs,
): boolean {
  // Resident profiles are exempt from the idle cap (ADR-0027).
  if (policy?.resident) return false;
  if (idleGraceMsFor(policy) > 0) return false;
  if (inputs.activeHuman || inputs.hasViewers || inputs.hasCdp) return false;
  return inputs.idleMs >= idleCapMsFor(policy);
}

// -- platform-loss recovery (profile DO) ----------------------------
// Cloudflare can stop a profile's container without the DO asking
// (a rollout, a process exit, a DO code deploy draining the object):
// the instance is simply gone the next time the DO looks. The DO
// restarts it from the stored config + rolling snapshot, but a
// container that dies immediately after every restart must not loop
// forever: at most PLATFORM_RESTART_LIMIT restarts inside a rolling
// hour, then the DO gives up and records a normal stop.

export const PLATFORM_RESTART_LIMIT = 3;
export const PLATFORM_RESTART_WINDOW_MS = 60 * 60 * 1000;

/** Restart timestamps still inside the rolling window, oldest first. */
export function recentPlatformRestarts(
  timestamps: number[] | undefined,
  now: number,
): number[] {
  return (timestamps ?? []).filter(
    (at) => at > 0 && now - at < PLATFORM_RESTART_WINDOW_MS,
  );
}

/** Whether one more platform-loss restart is allowed right now. */
export function platformRestartAllowed(
  timestamps: number[] | undefined,
  now: number,
): boolean {
  return (
    recentPlatformRestarts(timestamps, now).length < PLATFORM_RESTART_LIMIT
  );
}
