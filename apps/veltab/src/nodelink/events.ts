/**
 * Durable NodeLink event queue, ack watermark, and per-profile
 * ownership epoch table, persisted to cloud-node-state.json (0600,
 * atomic writes).
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { NODELINK_LIMITS } from "@veltab/contract";

const STATE_FILE = "cloud-node-state.json";

export interface PendingEvent {
  type: string;
  payload: unknown;
}

interface NodeLinkState {
  nextSeq: number;
  ackedSeq: number;
  pending: PendingEvent[];
  epochs: Record<string, number>;
}

function emptyState(): NodeLinkState {
  return { nextSeq: 1, ackedSeq: 0, pending: [], epochs: {} };
}

export class EventStore {
  private readonly path: string;
  private state: NodeLinkState;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.path = join(dataDir, STATE_FILE);
    this.state = this.load();
  }

  private load(): NodeLinkState {
    if (!existsSync(this.path)) return emptyState();
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<NodeLinkState>;
      return {
        nextSeq:
          typeof parsed.nextSeq === "number" && Number.isSafeInteger(parsed.nextSeq)
            ? parsed.nextSeq
            : 1,
        ackedSeq:
          typeof parsed.ackedSeq === "number" && Number.isSafeInteger(parsed.ackedSeq)
            ? parsed.ackedSeq
            : 0,
        pending: Array.isArray(parsed.pending) ? parsed.pending : [],
        epochs:
          parsed.epochs && typeof parsed.epochs === "object"
            ? (parsed.epochs as Record<string, number>)
            : {},
      };
    } catch {
      return emptyState();
    }
  }

  /** Append a new event, assign its seq, and persist. */
  append<T extends Record<string, unknown>>(type: string, payloadWithoutSeq: T): T & { seq: number };
  append(type: string, payloadWithoutSeq: unknown): unknown;
  append(type: string, payloadWithoutSeq: unknown): unknown {
    const seq = this.state.nextSeq++;
    const record =
      payloadWithoutSeq !== null && typeof payloadWithoutSeq === "object"
        ? (payloadWithoutSeq as Record<string, unknown>)
        : {};
    const payload = { ...record, seq };
    this.state.pending.push({ type, payload });
    const overflow = this.state.pending.length - NODELINK_LIMITS.maxEventResendBuffer;
    if (overflow > 0) this.state.pending.splice(0, overflow);
    this.save();
    return payload;
  }

  /**
   * Allocate the next seq without adding an event to the resend buffer
   * (used by ephemeral stream frames that are dropped across reconnects).
   */
  nextSeq(): number {
    const seq = this.state.nextSeq++;
    this.save();
    return seq;
  }

  /** Unacknowledged events in seq order. */
  pendingEvents(): PendingEvent[] {
    return this.state.pending.map((entry) => ({
      type: entry.type,
      payload: entry.payload,
    }));
  }

  /** Advance the ack watermark and drop every event at or below it. */
  ack(ackedSeq: number): void {
    if (!Number.isSafeInteger(ackedSeq)) return;
    if (ackedSeq > this.state.ackedSeq) this.state.ackedSeq = ackedSeq;
    this.state.pending = this.state.pending.filter((entry) => {
      const seq = (entry.payload as { seq?: unknown }).seq;
      return typeof seq !== "number" || seq > this.state.ackedSeq;
    });
    this.save();
  }

  getEpoch(profileId: string): number | undefined {
    const value = this.state.epochs[profileId];
    return typeof value === "number" ? value : undefined;
  }

  /** Raise the stored epoch; true when `epoch` is not stale. */
  noteEpoch(profileId: string, epoch: number): boolean {
    const existing = this.state.epochs[profileId];
    if (existing === undefined || epoch > existing) {
      this.state.epochs[profileId] = epoch;
      this.save();
      return true;
    }
    return epoch >= existing;
  }

  /** True when `epoch` is below the stored maximum for the profile. */
  isStale(profileId: string, epoch: number): boolean {
    const existing = this.state.epochs[profileId];
    return existing !== undefined && epoch < existing;
  }

  save(): void {
    const tmp = `${this.path}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, Buffer.from(JSON.stringify(this.state, null, 2), "utf8"));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
  }
}
