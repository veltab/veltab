/**
 * The JSON-file secure store: entry records (metadata +
 * sealed payload only, never plaintext secrets) under
 * DATA_DIR/vault.json, atomic writes at 0600 — the same
 * persistence pattern as the profile registry.
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { VaultEntryRecord, VaultStore } from "@veltab/gateway";

interface VaultFile {
  entries: VaultEntryRecord[];
}

export class JsonVaultStore implements VaultStore {
  private readonly path: string;
  private entries = new Map<string, VaultEntryRecord>();

  constructor(dataDir: string) {
    this.path = join(dataDir, "vault.json");
    mkdirSync(dataDir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const file = JSON.parse(readAll(this.path)) as VaultFile;
      this.entries = new Map((file.entries ?? []).map((entry) => [entry.id, entry]));
    } catch {
      // Corrupt store: keep it on disk for forensics, start empty.
      try {
        renameSync(this.path, `${this.path}.corrupt`);
      } catch {
        // Ignore.
      }
      this.entries = new Map();
    }
  }

  private save(): void {
    const payload = JSON.stringify({ entries: [...this.entries.values()] }, null, 2);
    const tmp = `${this.path}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, Buffer.from(payload, "utf8"));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
  }

  async list(): Promise<VaultEntryRecord[]> {
    return [...this.entries.values()];
  }

  async get(id: string): Promise<VaultEntryRecord | null> {
    return this.entries.get(id) ?? null;
  }

  async add(record: VaultEntryRecord): Promise<void> {
    this.entries.set(record.id, record);
    this.save();
  }

  async update(record: VaultEntryRecord): Promise<void> {
    this.entries.set(record.id, record);
    this.save();
  }

  async remove(id: string): Promise<void> {
    this.entries.delete(id);
    this.save();
  }
}

function readAll(path: string): string {
  const size = statSync(path).size;
  const buffer = Buffer.alloc(size);
  const fd = openSync(path, "r");
  try {
    let offset = 0;
    while (offset < size) {
      offset += readSync(fd, buffer, offset, size - offset, offset);
    }
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8");
}
