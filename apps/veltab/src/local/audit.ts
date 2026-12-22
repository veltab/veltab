/**
 * Append-only audit log (JSONL under DATA_DIR/audit.log, 10MB
 * rotation), the shared AuditLog port. Actor/action/detail lines
 * only — never secrets.
 */

import { appendFileSync, existsSync, renameSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import type { AuditLog } from "@veltab/browser";

const ROTATE_BYTES = 10 << 20;

interface AuditRow {
  at: string;
  actor: string;
  action: string;
  detail?: string | null;
}

export class JsonlAuditLog implements AuditLog {
  private readonly path: string;

  constructor(dataDir: string, private readonly clockIso: () => string) {
    this.path = join(dataDir, "audit.log");
  }

  async record(entry: { actor: string; action: string; detail?: string | null }): Promise<void> {
    try {
      if (existsSync(this.path) && statSync(this.path).size > ROTATE_BYTES) {
        renameSync(this.path, `${this.path}.1`);
      }
      const row: AuditRow = { at: this.clockIso(), ...entry };
      appendFileSync(this.path, `${JSON.stringify(row)}\n`);
    } catch {
      // Audit is best-effort; never fail the operation.
    }
  }

  async recent(limit: number): Promise<AuditRow[]> {
    if (!existsSync(this.path)) return [];
    const size = statSync(this.path).size;
    const start = Math.max(0, size - 256 * 1024);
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
    const rows: AuditRow[] = [];
    for (const line of buffer.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line) as AuditRow);
      } catch {
        // Torn tail line after rotation: skip.
      }
    }
    return rows.slice(-limit).reverse();
  }
}
