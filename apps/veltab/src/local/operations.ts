/**
 * Append-only profile operation stream (JSONL under
 * DATA_DIR/operations.log, 10MB rotation): the local store behind
 * the gateway's operations/metrics routes. One row per recorded
 * :verb command — kind, status, latency, actor. Never secrets.
 */

import {
  appendFileSync,
  existsSync,
  renameSync,
  statSync,
  openSync,
  readSync,
  closeSync,
} from "node:fs";
import { join } from "node:path";
import type { ProfileOperationEntry } from "@veltab/gateway";

const ROTATE_BYTES = 10 << 20;
const READ_TAIL_BYTES = 512 * 1024;

export class JsonlOperationLog {
  private readonly path: string;

  constructor(dataDir: string) {
    this.path = join(dataDir, "operations.log");
  }

  async record(entry: ProfileOperationEntry): Promise<void> {
    try {
      if (existsSync(this.path) && statSync(this.path).size > ROTATE_BYTES) {
        renameSync(this.path, `${this.path}.1`);
      }
      appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    } catch {
      // The operation stream is best-effort; never fail the command.
    }
  }

  /** Newest-first entries for one profile, at most `limit`. */
  async list(profileId: string, limit: number): Promise<ProfileOperationEntry[]> {
    if (!existsSync(this.path)) return [];
    const size = statSync(this.path).size;
    const start = Math.max(0, size - READ_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    const fd = openSync(this.path, "r");
    try {
      let offset = 0;
      while (offset < buffer.length) {
        offset += readSync(fd, buffer, offset, buffer.length - offset, start + offset);
      }
    } finally {
      closeSync(fd);
    }
    const rows: ProfileOperationEntry[] = [];
    for (const line of buffer.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as ProfileOperationEntry;
        if (row.profileId === profileId) rows.push(row);
      } catch {
        // Torn tail line after rotation: skip.
      }
    }
    return rows.reverse().slice(0, limit);
  }
}
