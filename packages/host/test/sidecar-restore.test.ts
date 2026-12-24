/**
 * Guest sidecar snapshot/restore round trip (WP6 tail 1).
 *
 * The sidecar is a standalone Node script (image/browser/
 * sidecar.mjs) with its own image-local dependencies, so this
 * test copies it into a scratch dir with stub `ws` / `jpeg-js`
 * modules — the camera paths those packages serve are not
 * exercised — and drives the real HTTP data plane on :9777.
 *
 * Regression coverage for the two defects that broke every
 * cloud start carrying an archive:
 *   1. the restore body limit was `2 << 30`, which overflows
 *      int32 to a negative number and rejected every restore
 *      with 413;
 *   2. restoreBytes only accepted `data/`-rooted entries while
 *      snapshotBytes produces data-relative ones, so the sidecar
 *      could not restore its own snapshots (500).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const SIDECAR = new URL(
  "../../../image/browser/sidecar.mjs",
  import.meta.url,
);
const TOKEN = "sidecar-test-token";
const BASE = "http://127.0.0.1:9777";

let scratch: string;
let dataDir: string;
let child: ChildProcess | undefined;

function headers(): Record<string, string> {
  return { "x-snapshot-token": TOKEN };
}

async function waitForHealth(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("sidecar did not become healthy");
}

/** Minimal ustar writer for hand-built restore payloads. */
function tarGz(entries: Array<{ name: string; data: string }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, "utf8");
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(
      `${Buffer.byteLength(entry.data).toString(8).padStart(11, "0")}\0`,
      124,
    );
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header);
    const data = Buffer.from(entry.data, "utf8");
    blocks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad > 0) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "veltab-sidecar-test-"));
  dataDir = join(scratch, "data");
  mkdirSync(dataDir, { recursive: true });
  // Stub the sidecar's image-local deps: the data plane never
  // touches them (camera passthrough is off).
  for (const [name, source] of [
    ["ws", "export class WebSocketServer {}\n"],
    [
      "jpeg-js",
      "export function decode() { throw new Error('stub'); }\n" +
        "export function encode() { throw new Error('stub'); }\n",
    ],
  ] as const) {
    const dir = join(scratch, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name, type: "module", main: "index.js" }),
    );
    writeFileSync(join(dir, "index.js"), source);
  }
  cpSync(SIDECAR, join(scratch, "sidecar.mjs"));
  child = spawn(process.execPath, [join(scratch, "sidecar.mjs")], {
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      SNAPSHOT_TOKEN: TOKEN,
    },
    stdio: "ignore",
  });
  await waitForHealth();
});

afterAll(() => {
  child?.kill("SIGKILL");
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe("sidecar snapshot/restore", () => {
  test("restores its own snapshot (data-relative entries, real body)", async () => {
    writeFileSync(join(dataDir, "marker.txt"), "hello-restore");
    mkdirSync(join(dataDir, "sub"), { recursive: true });
    writeFileSync(join(dataDir, "sub", "nested.txt"), "nested-body");

    const snapshot = await fetch(`${BASE}/snapshot`, { headers: headers() });
    expect(snapshot.status).toBe(200);
    const bytes = Buffer.from(await snapshot.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(0);

    rmSync(join(dataDir, "marker.txt"));
    rmSync(join(dataDir, "sub"), { recursive: true, force: true });

    const restored = await fetch(`${BASE}/restore`, {
      method: "POST",
      headers: headers(),
      body: bytes,
    });
    // 413 here is the int32-overflow limit regression; 500 is
    // the entry-format regression.
    expect(restored.status).toBe(200);
    expect(readFileSync(join(dataDir, "marker.txt"), "utf8")).toBe(
      "hello-restore",
    );
    expect(readFileSync(join(dataDir, "sub", "nested.txt"), "utf8")).toBe(
      "nested-body",
    );
  });

  test("accepts data/-rooted entries (cloud backup export format)", async () => {
    const payload = tarGz([{ name: "data/from-backup.txt", data: "bk" }]);
    const restored = await fetch(`${BASE}/restore`, {
      method: "POST",
      headers: headers(),
      body: payload,
    });
    expect(restored.status).toBe(200);
    expect(readFileSync(join(dataDir, "from-backup.txt"), "utf8")).toBe("bk");
  });

  test("rejects entries escaping the data root", async () => {
    const payload = tarGz([{ name: "../evil.txt", data: "nope" }]);
    const restored = await fetch(`${BASE}/restore`, {
      method: "POST",
      headers: headers(),
      body: payload,
    });
    expect(restored.status).toBe(500);
    expect(existsSync(join(scratch, "evil.txt"))).toBe(false);
  });
});
