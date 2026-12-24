import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveNotifyKey } from "./notify-key";

describe("resolveNotifyKey", () => {
  test("generates a 0600 key file on first start and reuses it", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "veltab-notify-key-"));
    const first = resolveNotifyKey({ dataDir });
    expect(first).not.toBeNull();
    expect(first!.length).toBe(32);
    const mode = statSync(join(dataDir, "notify.key")).mode & 0o777;
    expect(mode).toBe(0o600);
    // Stable across restarts: credential rotation cannot change it.
    const second = resolveNotifyKey({ dataDir });
    expect(second!.equals(first!)).toBe(true);
  });

  test("a malformed key file resolves to null instead of a wrong key", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "veltab-notify-key-"));
    writeFileSync(join(dataDir, "notify.key"), "not-a-key");
    expect(resolveNotifyKey({ dataDir })).toBeNull();
  });
});
