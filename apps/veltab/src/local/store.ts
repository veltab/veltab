/**
 * The JSON-file profile store: atomic-write documents under
 * DATA_DIR, the ProfileRepo port for the shared service. Format
 * and filenames unchanged from the Go agent (registry.json), so a
 * rebuilt server reads an existing data dir.
 */

import { mkdirSync, openSync, readSync, writeSync, closeSync, statSync, renameSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ProfileRecord, ProfileRepo } from "@veltab/browser";

interface Registry {
  profiles: ProfileRecord[];
}

export class JsonProfileStore implements ProfileRepo {
  private readonly registryPath: string;
  private profiles = new Map<string, ProfileRecord>();

  constructor(dataDir: string) {
    this.registryPath = join(dataDir, "registry.json");
    mkdirSync(dataDir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!existsSync(this.registryPath)) return;
    const raw = readAll(this.registryPath);
    try {
      const registry = JSON.parse(raw) as Registry;
      this.profiles = new Map(
        (registry.profiles ?? []).map((profile) => [profile.id, profile]),
      );
    } catch {
      // Corrupt registry: keep it on disk for forensics, start empty.
      try {
        renameSync(this.registryPath, `${this.registryPath}.corrupt`);
      } catch {
        // Ignore.
      }
      this.profiles = new Map();
    }
  }

  private save(): void {
    const payload = JSON.stringify(
      { profiles: [...this.profiles.values()] },
      null,
      2,
    );
    const tmp = `${this.registryPath}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, Buffer.from(payload, "utf8"));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.registryPath);
  }

  async add(profile: ProfileRecord): Promise<void> {
    this.profiles.set(profile.id, profile);
    this.save();
  }

  async get(id: string): Promise<ProfileRecord | null> {
    return this.profiles.get(id) ?? null;
  }

  async list(): Promise<ProfileRecord[]> {
    return [...this.profiles.values()];
  }

  async update(profile: ProfileRecord): Promise<void> {
    this.profiles.set(profile.id, profile);
    this.save();
  }

  async remove(id: string): Promise<void> {
    this.profiles.delete(id);
    this.save();
  }

  async byName(name: string): Promise<ProfileRecord | null> {
    const lower = name.toLowerCase();
    for (const profile of this.profiles.values()) {
      if (profile.displayName.toLowerCase() === lower) return profile;
    }
    return null;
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

// (unlinkSync reserved for future registry compaction)
void unlinkSync;
