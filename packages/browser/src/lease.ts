/**
 * The watch/control model, as pure state transitions plus an
 * optional in-memory manager.
 *
 * Humans mostly watch while AI operates: watch mode is a view-only
 * stream that never disturbs automation. Control mode holds a
 * lease that drops CDP connections and pauses MCP page operations
 * until released or expired.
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

/** Persistable lease/presence state for one profile. */
export interface LeaseEntryState {
  holder: string;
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
    expiresAt: 0,
    viewers: 0,
    cdpConns: 0,
    watchers: {},
    lastAutomationAt: 0,
    lastActivityAt: now,
  };
}

/** The presence snapshot the wire carries for one profile. */
export interface LeaseSnapshot {
  controller: Controller;
  holder?: string;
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
}

/**
 * Attempt to take the human control lease. An active lease held by
 * someone else is refused unless `force`.
 */
export function tryAcquire(
  entry: LeaseEntryState,
  input: { holder: string; force: boolean; now: number; leaseMinutes?: number },
): AcquireResult {
  const minutes = input.leaseMinutes ?? DEFAULTS.leaseMinutes;
  if (
    !input.force &&
    entry.holder !== "" &&
    entry.holder !== input.holder &&
    input.now < entry.expiresAt
  ) {
    return { entry, holder: entry.holder, acquired: false };
  }
  return {
    entry: {
      ...entry,
      holder: input.holder,
      expiresAt: input.now + minutes * 60_000,
      lastActivityAt: input.now,
    },
    holder: input.holder,
    acquired: true,
  };
}

/** Extend the lease when the holder matches; no-op otherwise. */
export function heartbeatLease(
  entry: LeaseEntryState,
  input: { holder: string; now: number; leaseMinutes?: number },
): LeaseEntryState {
  if (entry.holder !== input.holder) return entry;
  const minutes = input.leaseMinutes ?? DEFAULTS.leaseMinutes;
  return { ...entry, expiresAt: input.now + minutes * 60_000 };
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
    snapshot.expiresAt = entry.expiresAt;
  } else if (entry.cdpConns > 0 || now - entry.lastAutomationAt < 60_000) {
    snapshot.controller = "automation";
  }
  return snapshot;
}

/**
 * In-memory manager over the pure transitions, mirroring the Go
 * agent's `lease.Manager`. `onHumanAcquire` lets the server drop
 * automation connections when a human takes control.
 */
export class LeaseManager {
  readonly entries = new Map<string, LeaseEntryState>();
  onHumanAcquire: ((profileId: string) => void) | null = null;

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
    if (result.acquired) this.onHumanAcquire?.(id);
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
