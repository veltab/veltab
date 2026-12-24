#!/usr/bin/env node
/**
 * The in-image profile-data sidecar — one Node process serving
 * every guest-side duty both editions rely on (contract:
 * @veltab/contract guest.ts):
 *
 *   HTTP  9777  profile data plane (snapshot/restore/extensions/
 *               downloads/disk/logs/tls-probe/desktop screenshot
 *               + frame-change probe), bearer-checked by
 *               x-snapshot-token except /health
 *   TCP   9222  CDP relay to Chromium's loopback-only 9223
 *   WS    6902  camera ingest (one binary JPEG per message) into
 *               the fixed-slot Y4M file (only when
 *               CAMERA_PASSTHROUGH=1)
 *
 * Also writes /tmp/restore-done, the flag the entrypoint's
 * RESTORE_HOLD waits on before launching the browser.
 */
import { createServer } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { connect, createServer as createTcpServer } from "node:net";
import {
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeSync,
  writeFileSync,
  appendFileSync,
  renameSync,
  statSync,
  readdirSync,
  rmSync,
  closeSync,
  existsSync,
} from "node:fs";
import { join, basename, dirname, resolve } from "node:path";
import { gzipSync, gunzipSync, inflateRawSync } from "node:zlib";
import { WebSocketServer } from "ws";
import { decode as decodeJpeg, encode as encodeJpeg } from "jpeg-js";

const DATA = process.env.DATA_DIR || "/data";
const TOKEN = process.env.SNAPSHOT_TOKEN || "";
const FLAG = "/tmp/restore-done";
const CDP_LISTEN = 9222;
const CDP_TARGET = { host: "127.0.0.1", port: 9223 };
const CAMERA_ENABLED = process.env.CAMERA_PASSTHROUGH === "1";
const CAMERA_PORT = 6902;
const CAMERA_SLOT = join(DATA, "camera", "cam.y4m");

const EXCLUDE_PARTS = new Set([
  "Cache", "Code Cache", "GPUCache", "ShaderCache", "Crashpad",
  "SingletonLock", "SingletonCookie", "SingletonSocket",
]);
const EXTENSION_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_EXTENSION_TOTAL = 64 << 20;
const MAX_EXTENSION_FILE = 16 << 20;
const MAX_DOWNLOAD = 10 << 20;
// Restore body cap: 2 GiB, written as a product — `2 << 30` would
// overflow int32 to a negative limit and reject every restore.
const MAX_RESTORE_BYTES = 2 * 1024 * 1024 * 1024;

// ----------------------------------------------------------------
// Minimal ustar tar with gzip stored... gzip via zlib (sync; the
// sidecar serves one request at a time effectively).

function tarHeader(name, size) {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write(size.toString(8).padStart(11, "0") + "\0", 124, "utf8");
  block.write("0000600\0", 136, "utf8"); // mode
  block.write("        ", 148, "utf8"); // checksum placeholder
  block.write("ustar\0", 257, "utf8");
  block.write("00", 263, "utf8");
  block[156] = 0x30; // regular file
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "utf8");
  return block;
}

function writeTar(entries) {
  const chunks = [];
  for (const entry of entries) {
    chunks.push(tarHeader(entry.name, entry.data.length), entry.data);
    const remainder = entry.data.length % 512;
    if (remainder) chunks.push(Buffer.alloc(512 - remainder));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function walkData(visit) {
  const walk = (dir, prefix) => {
    let names = [];
    try {
      names = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of names) {
      if (EXCLUDE_PARTS.has(item.name)) continue;
      const full = join(dir, item.name);
      const arc = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        walk(full, arc);
      } else if (item.isFile()) {
        try {
          visit(full, arc);
        } catch {
          // File vanished mid-snapshot; skip it.
        }
      }
    }
  };
  walk(DATA, "");
}

function snapshotBytes() {
  const entries = [];
  walkData((full, arc) => {
    const data = readFileSyncFor(full);
    entries.push({ name: arc, data });
  });
  return gzipSync(writeTar(entries));
}

function readFileSyncFor(path) {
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
  return buffer;
}

function safeJoin(root, relative) {
  const full = resolve(root, relative);
  if (full !== root && !full.startsWith(root + "/")) return null;
  return full;
}

function restoreBytes(tarGz) {
  const raw = tarGz[0] === 0x1f && tarGz[1] === 0x8b ? gunzipSync(tarGz) : tarGz;
  let offset = 0;
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.toString("utf8", 0, 100).replace(/\0.*$/, "");
    const size = parseInt(header.toString("utf8", 124, 136).replace(/\0.*$/, "").trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 0x30);
    offset += 512;
    const data = raw.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type !== "0" && type !== "\0") continue;
    const clean = name.replace(/^\.\//, "");
    if (clean.startsWith("/") || clean.split("/").includes("..")) {
      throw new Error(`invalid tar entry path ${name}`);
    }
    // Snapshot archives are rooted at the data directory itself:
    // snapshotBytes walks DATA with an empty archive prefix, so
    // entries arrive as plain relative paths. Archives re-rooted
    // under `data/` (the cloud backup export format) are accepted
    // too — strip one leading `data/` segment. safeJoin below is
    // the containment guard for everything else.
    const relative = clean.startsWith("data/")
      ? clean.slice("data/".length)
      : clean;
    if (relative === "" || relative === "data") continue;
    const full = safeJoin(DATA, relative);
    if (!full) throw new Error(`invalid tar entry path ${name}`);
    mkdirSync(dirname(full), { recursive: true });
    const fd = openSync(full, "w");
    try {
      writeSync(fd, data);
    } finally {
      closeSync(fd);
    }
  }
}

// ----------------------------------------------------------------
// Camera: JPEG -> 640x480 I420 -> single-frame Y4M slot.

const CAM_W = 640;
const CAM_H = 480;
const FRAME_BYTES = (CAM_W * CAM_H * 3) / 2;
const Y4M_HEADER = "YUV4MPEG2 W640 H480 F30:1 Ip A1:1 C420jpeg\n";
const FRAME_OFFSET = Buffer.byteLength(Y4M_HEADER) + Buffer.byteLength("FRAME\n");

function blackFrame() {
  const frame = Buffer.alloc(FRAME_BYTES);
  frame.fill(16, 0, CAM_W * CAM_H);
  frame.fill(128, CAM_W * CAM_H);
  return frame;
}

function createCameraSlot() {
  mkdirSync(dirname(CAMERA_SLOT), { recursive: true });
  const content = Buffer.concat([
    Buffer.from(Y4M_HEADER, "utf8"),
    Buffer.from("FRAME\n", "utf8"),
    blackFrame(),
  ]);
  // eslint-disable-next-line no-undef
  writeFileSync(CAMERA_SLOT, content);
}

function writeCameraFrame(jpeg) {
  const cfg = decodeJpeg(jpeg, { useTArray: true });
  if (cfg.width <= 0 || cfg.height <= 0 || cfg.width > 4096 || cfg.height > 4096) {
    throw new Error(`jpeg dimensions ${cfg.width}x${cfg.height} out of range`);
  }
  const rgba = cfg.data;
  const srcW = cfg.width;
  const srcH = cfg.height;
  // Center-crop to 4:3, nearest-neighbor scale to 640x480, BT.601
  // limited range, 2x2-averaged chroma (the Go receiver's pipeline;
  // nearest-neighbor suffices at these sizes).
  let cropW = srcW;
  let cropH = srcH;
  if (srcW * CAM_H > srcH * CAM_W) cropW = Math.floor((srcH * CAM_W) / CAM_H);
  else cropH = Math.floor((srcW * CAM_H) / CAM_W);
  if (cropW < 1) cropW = 1;
  if (cropH < 1) cropH = 1;
  const offX = Math.floor((srcW - cropW) / 2);
  const offY = Math.floor((srcH - cropH) / 2);
  const at = (sx, sy) => {
    const base = ((offY + sy) * srcW + (offX + sx)) * 4;
    return [rgba[base], rgba[base + 1], rgba[base + 2]];
  };
  const frame = Buffer.alloc(FRAME_BYTES);
  const yPlane = frame.subarray(0, CAM_W * CAM_H);
  const uPlane = frame.subarray(CAM_W * CAM_H, CAM_W * CAM_H + (CAM_W * CAM_H) / 4);
  const vPlane = frame.subarray(CAM_W * CAM_H + (CAM_W * CAM_H) / 4);
  for (let y = 0; y < CAM_H; y++) {
    const sy = Math.min(cropH - 1, Math.floor(((y + 0.5) * cropH) / CAM_H));
    for (let x = 0; x < CAM_W; x++) {
      const sx = Math.min(cropW - 1, Math.floor(((x + 0.5) * cropW) / CAM_W));
      const [r, g, b] = at(sx, sy);
      yPlane[y * CAM_W + x] = clamp8(0.257 * r + 0.504 * g + 0.098 * b + 16);
    }
  }
  for (let cy = 0; cy < CAM_H / 2; cy++) {
    for (let cx = 0; cx < CAM_W / 2; cx++) {
      let sr = 0; let sg = 0; let sb = 0;
      for (const [dy, dx] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
        const [r, g, b] = at(Math.min(cropW - 1, cx * 2 + dx), Math.min(cropH - 1, cy * 2 + dy));
        sr += r; sg += g; sb += b;
      }
      const r = sr / 4; const g = sg / 4; const b = sb / 4;
      const i = cy * (CAM_W / 2) + cx;
      uPlane[i] = clamp8(-0.148 * r - 0.291 * g + 0.439 * b + 128);
      vPlane[i] = clamp8(0.439 * r - 0.368 * g - 0.071 * b + 128);
    }
  }
  const fd = openSync(CAMERA_SLOT, "r+");
  try {
    writeSync(fd, frame, 0, FRAME_BYTES, FRAME_OFFSET);
  } finally {
    closeSync(fd);
  }
}

function clamp8(value) {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return Math.floor(value + 0.5);
}

// ----------------------------------------------------------------
// Data-plane HTTP API (9777)

function reply(res, code, body = "ok", contentType = "text/plain") {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(code, { "content-type": contentType, "content-length": payload.length });
  res.end(payload);
}

function replyJson(res, code, value) {
  reply(res, code, JSON.stringify(value), "application/json");
}

function authorized(req) {
  return Boolean(TOKEN) && req.headers["x-snapshot-token"] === TOKEN;
}

function readBody(req, limit) {
  return new Promise((resolvePromise, rejectPromise) => {
    const length = Number(req.headers["content-length"] ?? "0");
    if (length > limit) {
      rejectPromise(new Error("too large"));
      return;
    }
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limit) {
        rejectPromise(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolvePromise(Buffer.concat(chunks)));
    req.on("error", rejectPromise);
  });
}

function listExtensions() {
  const dir = join(DATA, "extensions");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isDirectory() && EXTENSION_NAME.test(item.name))
    .map((item) => ({ name: item.name, enabled: true }));
}

function dirSize(path) {
  let total = 0;
  const walk = (current) => {
    let items = [];
    try {
      items = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const full = join(current, item.name);
      if (item.isDirectory()) walk(full);
      else {
        try {
          total += statSync(full).size;
        } catch {
          // Vanished mid-walk.
        }
      }
    }
  };
  walk(path);
  return total;
}

function cleanCacheDirs() {
  let freed = 0;
  const candidates = ["Cache", "Code Cache", "GPUCache", "ShaderCache", "Crashpad"];
  const walk = (current, depth) => {
    let items = [];
    try {
      items = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const full = join(current, item.name);
      if (!item.isDirectory()) continue;
      if (candidates.includes(item.name)) {
        try {
          freed += dirSize(full);
          rmSync(full, { recursive: true, force: true });
        } catch {
          // Best effort.
        }
        continue;
      }
      if (depth < 6) walk(full, depth + 1);
    }
  };
  walk(DATA, 0);
  return freed;
}

function collectLogs() {
  const logs = [];
  for (const name of ["chrome.log", "sidecar.log", "gost.log", "snapshot.log"]) {
    const full = join("/tmp", name);
    try {
      const size = statSync(full).size;
      const start = Math.max(0, size - 32 * 1024);
      const buffer = Buffer.alloc(size - start);
      const fd = openSync(full, "r");
      try {
        readSync(fd, buffer, 0, buffer.length, start);
      } finally {
        closeSync(fd);
      }
      logs.push(`--- ${name} ---\n${buffer.toString("utf8")}`);
    } catch {
      // Absent log: skip.
    }
  }
  return logs.join("\n");
}

// ----------------------------------------------------------------
// TLS ClientHello probe (selfcheck): a one-shot loopback TCP
// listener records the extension list of the first ClientHello the
// browser sends it. The control plane arms the probe, navigates a
// throwaway tab at https://127.0.0.1:<port>/ (loopback is never
// proxied, and the handshake dies right after the ClientHello —
// that is all the probe needs), then reads the result and diffs
// it against the vanilla Chromium baseline. The handshake is
// never completed and no traffic leaves the container.

let tlsProbeServer = null;
let tlsProbeState = { state: "idle", extensions: null };
let tlsProbeTimer = null;

function parseClientHelloExtensions(buf) {
  // TLS record header: type(1) version(2) length(2).
  if (buf.length < 5 || buf[0] !== 22) return null;
  const recordLength = buf.readUInt16BE(3);
  if (buf.length < 5 + recordLength) return null; // incomplete
  const record = buf.subarray(5, 5 + recordLength);
  // Handshake header: type(1) length(3); 1 = ClientHello.
  if (record.length < 4 || record[0] !== 1) return null;
  const bodyLength =
    (record[1] << 16) | (record[2] << 8) | record[3];
  const body = record.subarray(4, 4 + bodyLength);
  let offset = 0;
  const skip = (count) => {
    if (
      !Number.isInteger(count) ||
      offset + count > body.length
    ) {
      throw new Error("short hello");
    }
    offset += count;
  };
  skip(34); // legacy version (2) + random (32)
  skip(1 + body[offset]); // session id
  skip(2 + body.readUInt16BE(offset)); // cipher suites
  skip(1 + body[offset]); // compression methods
  if (offset + 2 > body.length) return [];
  const extensionsLength = body.readUInt16BE(offset);
  offset += 2;
  const extensionsEnd = Math.min(
    offset + extensionsLength,
    body.length,
  );
  const extensions = [];
  while (offset + 4 <= extensionsEnd) {
    const type = body.readUInt16BE(offset);
    const length = body.readUInt16BE(offset + 2);
    extensions.push(type);
    offset += 4 + length;
  }
  return extensions;
}

function closeTlsProbe() {
  if (tlsProbeTimer) clearTimeout(tlsProbeTimer);
  tlsProbeTimer = null;
  if (tlsProbeServer) tlsProbeServer.close();
  tlsProbeServer = null;
}

function armTlsProbe() {
  closeTlsProbe();
  tlsProbeState = { state: "pending", extensions: null };
  const server = createTcpServer((socket) => {
    const chunks = [];
    let total = 0;
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total > 65536) {
        socket.destroy();
        return;
      }
      let extensions = null;
      try {
        extensions = parseClientHelloExtensions(
          Buffer.concat(chunks, total),
        );
      } catch {
        extensions = null;
      }
      if (extensions) {
        tlsProbeState = { state: "captured", extensions };
        socket.destroy();
        closeTlsProbe();
      }
    });
    socket.on("error", () => {});
  });
  tlsProbeServer = server;
  return new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      tlsProbeTimer = setTimeout(() => {
        if (tlsProbeState.state === "pending") {
          tlsProbeState = { state: "timeout", extensions: null };
        }
        closeTlsProbe();
      }, 20000);
      resolvePromise(server.address().port);
    });
  });
}

/** Capture env for scrot: pinned explicitly, because the sidecar's
 * own process env carries neither DISPLAY nor the browser user's
 * Xauthority path. */
function scrotEnv() {
  return {
    ...process.env,
    DISPLAY: process.env.DISPLAY || ":99",
    XAUTHORITY: process.env.XAUTHORITY || "/home/chrome/.Xauthority",
  };
}

/**
 * JPEG of the X desktop (the root window of the KasmVNC display) —
 * the same frame the takeover player streams, browser chrome and
 * all. scrot ships in the image for this one call.
 */
function desktopScreenshotBytes() {
  const target = `/tmp/sidecar-shot-${process.pid}.jpg`;
  try {
    execFileSync("scrot", ["-q", "80", target], {
      env: scrotEnv(),
      timeout: 10000,
      stdio: "ignore",
    });
    return readFileSync(target);
  } finally {
    rmSync(target, { force: true });
  }
}

// ----------------------------------------------------------------
// Frame probe: change detection behind the console card preview.
//
// The console used to re-download the full desktop JPEG on a blind
// 60s timer per visible card. Instead the sidecar watches the
// display itself: every PROBE_INTERVAL_MS it captures a grid of
// small sample tiles (scrot -a), reduces each to quantized
// per-block luminance means, and compares against the baseline
// grid. The
// frame version (<boot>.<counter>) bumps only when the share of
// blocks that moved by at least PROBE_BLOCK_DELTA quantized steps
// exceeds PROBE_CHANGE_FRACTION — a blinking cursor or a ticking
// seconds clock moves a handful of blocks and never bumps, a
// navigation or scroll moves most of them. The boot segment makes
// the version unique per sidecar start, so a container recreate
// (start/restart) invalidates every client's cached frame without
// any explicit signal; POST /screenshot/invalidate covers the
// in-container transitions. Clients poll the tiny version JSON and
// download a frame only when the version moved.

const PROBE_INTERVAL_MS = 2000;
const PROBE_BLOCK_DELTA = 2;
const PROBE_CHANGE_FRACTION = 0.03;
const PROBE_TILE_BLOCKS_X = 20;
const PROBE_TILE_BLOCKS_Y = 12;
const THUMB_WIDTH = 960;
const FRAME_BOOT = Math.random().toString(36).slice(2, 8);

const frameState = {
  counter: 0,
  width: 0,
  height: 0,
  /** Quantized block grid of the last accepted frame. */
  baseline: null,
  /** True while the display is unreachable (or not yet seen). */
  down: true,
  probing: false,
  /** {version, bytes} — thumbnail cached per frame version. */
  thumbCache: null,
};

function frameVersion() {
  return `${FRAME_BOOT}.${frameState.counter}`;
}

function bumpFrameVersion() {
  frameState.counter += 1;
  frameState.thumbCache = null;
}

/**
 * Sample tiles on a 4x3 grid spread over the whole display. The
 * grid shape matters: an earlier five-tile layout (quadrant
 * centers only) systematically missed the corners and edges —
 * live validation caught a page whose text sat outside every
 * tile and scrolled without ever bumping the version. Twelve
 * smaller tiles at the same total pixel count cover the screen
 * evenly; a navigation or scroll moves most of them, while a
 * clock or caret still only touches a block or two.
 */
function probeTiles(width, height) {
  const tileW = Math.max(128, Math.min(400, Math.round(width / 7)));
  const tileH = Math.max(
    72,
    Math.min(225, Math.round((tileW * 9) / 16)),
  );
  const tiles = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      const cx = ((col + 0.5) / 4) * width;
      const cy = ((row + 0.5) / 3) * height;
      tiles.push({
        x: Math.min(
          width - tileW,
          Math.max(0, Math.round(cx - tileW / 2)),
        ),
        y: Math.min(
          height - tileH,
          Math.max(0, Math.round(cy - tileH / 2)),
        ),
        w: tileW,
        h: tileH,
      });
    }
  }
  return tiles;
}

/** One scrot region capture, async so the CDP relay keeps breathing
 * between tiles. */
function scrotRegionJpeg(tile) {
  const target = `/tmp/sidecar-probe-${process.pid}.jpg`;
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      "scrot",
      ["-a", `${tile.x},${tile.y},${tile.w},${tile.h}`, "-q", "60", target],
      { env: scrotEnv(), timeout: 10000 },
      (error) => {
        if (error) {
          rmSync(target, { force: true });
          rejectPromise(error);
          return;
        }
        try {
          resolvePromise(readFileSync(target));
        } catch (readError) {
          rejectPromise(readError);
        } finally {
          rmSync(target, { force: true });
        }
      },
    );
  });
}

/** Reduce one tile JPEG to quantized per-block luminance means. */
function tileBlocks(jpeg) {
  const decoded = decodeJpeg(jpeg, { useTArray: true });
  const { data, width, height } = decoded;
  const blocks = new Uint8Array(PROBE_TILE_BLOCKS_X * PROBE_TILE_BLOCKS_Y);
  const blockW = width / PROBE_TILE_BLOCKS_X;
  const blockH = height / PROBE_TILE_BLOCKS_Y;
  for (let by = 0; by < PROBE_TILE_BLOCKS_Y; by++) {
    for (let bx = 0; bx < PROBE_TILE_BLOCKS_X; bx++) {
      const x0 = Math.floor(bx * blockW);
      const x1 = Math.max(x0 + 1, Math.floor((bx + 1) * blockW));
      const y0 = Math.floor(by * blockH);
      const y1 = Math.max(y0 + 1, Math.floor((by + 1) * blockH));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        let offset = (y * width + x0) * 4;
        for (let x = x0; x < x1; x++) {
          sum += (data[offset] + data[offset + 1] + data[offset + 2]) / 3;
          offset += 4;
          count++;
        }
      }
      blocks[by * PROBE_TILE_BLOCKS_X + bx] = (sum / count) >> 4;
    }
  }
  return blocks;
}

async function probeFrame() {
  if (frameState.probing) return;
  frameState.probing = true;
  try {
    if (!frameState.width) {
      // First contact: one full capture fixes the display geometry.
      const full = decodeJpeg(desktopScreenshotBytes(), {
        useTArray: true,
      });
      frameState.width = full.width;
      frameState.height = full.height;
    }
    const parts = [];
    for (const tile of probeTiles(frameState.width, frameState.height)) {
      parts.push(tileBlocks(await scrotRegionJpeg(tile)));
    }
    const current = new Uint8Array(
      PROBE_TILE_BLOCKS_X * PROBE_TILE_BLOCKS_Y * parts.length,
    );
    parts.forEach((part, index) => current.set(part, index * part.length));
    if (frameState.down || !frameState.baseline) {
      // The display (re)appeared: whatever it shows is a new frame.
      frameState.down = false;
      frameState.baseline = current;
      bumpFrameVersion();
      return;
    }
    let changed = 0;
    for (let i = 0; i < current.length; i++) {
      if (
        Math.abs(current[i] - frameState.baseline[i]) >= PROBE_BLOCK_DELTA
      ) {
        changed++;
      }
    }
    if (changed / current.length > PROBE_CHANGE_FRACTION) {
      frameState.baseline = current;
      bumpFrameVersion();
    }
  } catch {
    // Display unreachable (browser down / X restarting). The next
    // successful probe bumps the version via the down transition.
    frameState.down = true;
  } finally {
    frameState.probing = false;
  }
}

function startFrameProbe() {
  const timer = setInterval(() => {
    void probeFrame();
  }, PROBE_INTERVAL_MS);
  timer.unref();
  void probeFrame();
}

/** Box-downscale a desktop JPEG to THUMB_WIDTH for card/rail use;
 * frames already that narrow pass through untouched. Cached per
 * frame version by thumbScreenshotBytes. */
function downscaleJpeg(jpeg) {
  const decoded = decodeJpeg(jpeg, { useTArray: true });
  const { data, width, height } = decoded;
  if (width <= THUMB_WIDTH) return jpeg;
  const targetW = THUMB_WIDTH;
  const targetH = Math.max(1, Math.round((height * THUMB_WIDTH) / width));
  const out = new Uint8Array(targetW * targetH * 4);
  const scaleX = width / targetW;
  const scaleY = height / targetH;
  for (let ty = 0; ty < targetH; ty++) {
    const y0 = Math.floor(ty * scaleY);
    const y1 = Math.max(y0 + 1, Math.floor((ty + 1) * scaleY));
    for (let tx = 0; tx < targetW; tx++) {
      const x0 = Math.floor(tx * scaleX);
      const x1 = Math.max(x0 + 1, Math.floor((tx + 1) * scaleX));
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        let offset = (y * width + x0) * 4;
        for (let x = x0; x < x1; x++) {
          r += data[offset];
          g += data[offset + 1];
          b += data[offset + 2];
          offset += 4;
          count++;
        }
      }
      const target = (ty * targetW + tx) * 4;
      out[target] = r / count;
      out[target + 1] = g / count;
      out[target + 2] = b / count;
      out[target + 3] = 255;
    }
  }
  const encoded = encodeJpeg(
    { data: out, width: targetW, height: targetH },
    72,
  );
  return Buffer.from(encoded.data);
}

/** Desktop JPEG downscaled for previews; one capture per version. */
function thumbScreenshotBytes() {
  const version = frameVersion();
  if (frameState.thumbCache?.version === version) {
    return frameState.thumbCache.bytes;
  }
  const bytes = downscaleJpeg(desktopScreenshotBytes());
  frameState.thumbCache = { version, bytes };
  return bytes;
}

async function handleDataRequest(req, res) {
  const url = new URL(req.url, "http://sidecar");
  const path = url.pathname;
  const name = url.searchParams.get("name") ?? "";
  if (path === "/health") return reply(res, 200);
  if (!authorized(req)) return reply(res, 401, "unauthorized");
  try {
    if (req.method === "GET" && path === "/snapshot") {
      return reply(res, 200, snapshotBytes(), "application/x-tar");
    }
    if (req.method === "POST" && path === "/restore") {
      const body = await readBody(req, MAX_RESTORE_BYTES);
      restoreBytes(body);
      if (url.searchParams.get("hold") !== "1") {
        // eslint-disable-next-line no-undef
        writeFileSync(FLAG, "");
      }
      return reply(res, 200);
    }
    if (req.method === "POST" && path === "/skip") {
      // eslint-disable-next-line no-undef
      writeFileSync(FLAG, "");
      return reply(res, 200);
    }
    if (req.method === "GET" && path === "/extensions") {
      return replyJson(res, 200, { extensions: listExtensions() });
    }
    if (req.method === "POST" && path === "/extension") {
      if (!EXTENSION_NAME.test(name)) return reply(res, 400, "invalid extension name");
      const zip = await readBody(req, MAX_EXTENSION_FILE);
      const target = safeJoin(join(DATA, "extensions"), name);
      if (!target) return reply(res, 400, "invalid extension name");
      const staging = safeJoin("/tmp", `sidecar-ext-${process.pid}`);
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      unzipInto(zip, staging);
      const entries = readdirSync(staging, { withFileTypes: true });
      const root = entries.length === 1 && entries[0].isDirectory()
        ? join(staging, entries[0].name)
        : staging;
      rmSync(target, { recursive: true, force: true });
      mkdirSync(dirname(target), { recursive: true });
      // eslint-disable-next-line no-undef
      renameSync(root, target);
      rmSync(staging, { recursive: true, force: true });
      return reply(res, 200);
    }
    if (req.method === "DELETE" && path === "/extension") {
      if (!EXTENSION_NAME.test(name)) return replyJson(res, 400, { error: "invalid extension name" });
      rmSync(safeJoin(join(DATA, "extensions"), name) ?? "", { recursive: true, force: true });
      return replyJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && path === "/downloads") {
      const dir = join(DATA, "Downloads");
      const downloads = [];
      try {
        for (const item of readdirSync(dir, { withFileTypes: true })) {
          if (!item.isFile()) continue;
          downloads.push({
            filename: item.name,
            sizeBytes: statSync(join(dir, item.name)).size,
          });
        }
      } catch {
        // No Downloads dir yet.
      }
      return replyJson(res, 200, { downloads });
    }
    if (req.method === "GET" && path === "/download") {
      const full = safeJoin(join(DATA, "Downloads"), name);
      if (!full || !existsSync(full)) return reply(res, 404, "not found");
      const size = statSync(full).size;
      if (size > MAX_DOWNLOAD) return reply(res, 413, "too large");
      return replyJson(res, 200, {
        filename: name,
        contentBase64: readFileSyncFor(full).toString("base64"),
      });
    }
    if (req.method === "POST" && path === "/upload") {
      const full = safeJoin(join(DATA, "uploads"), basename(name));
      if (!full) return reply(res, 400, "invalid upload name");
      const body = await readBody(req, 64 << 20);
      mkdirSync(dirname(full), { recursive: true });
      const fd = openSync(full, "w");
      try {
        writeSync(fd, body);
      } finally {
        closeSync(fd);
      }
      return reply(res, 200);
    }
    if (req.method === "GET" && path === "/disk") {
      const totalBytes = dirSize(DATA);
      let cacheBytes = 0;
      for (const cache of ["Cache", "Code Cache", "GPUCache", "ShaderCache"]) {
        try {
          cacheBytes += dirSize(join(DATA, cache));
        } catch {
          // Absent.
        }
      }
      return replyJson(res, 200, {
        totalMb: Math.round(totalBytes / (1024 * 1024)),
        cacheMb: Math.round(cacheBytes / (1024 * 1024)),
      });
    }
    if (req.method === "POST" && path === "/clean-cache") {
      const freed = cleanCacheDirs();
      return replyJson(res, 200, { ok: true, freedBytes: freed });
    }
    if (req.method === "GET" && path === "/logs") {
      return reply(res, 200, collectLogs());
    }
    if (req.method === "GET" && path === "/screenshot") {
      if (url.searchParams.get("thumb") === "1") {
        return reply(res, 200, thumbScreenshotBytes(), "image/jpeg");
      }
      return reply(res, 200, desktopScreenshotBytes(), "image/jpeg");
    }
    if (req.method === "GET" && path === "/screenshot/version") {
      return replyJson(res, 200, {
        version: frameVersion(),
        width: frameState.width || null,
        height: frameState.height || null,
      });
    }
    if (req.method === "POST" && path === "/screenshot/invalidate") {
      bumpFrameVersion();
      return replyJson(res, 200, { version: frameVersion() });
    }
    if (req.method === "POST" && path === "/tls-probe") {
      const port = await armTlsProbe();
      return replyJson(res, 200, { port });
    }
    if (req.method === "GET" && path === "/tls-probe/result") {
      return replyJson(res, 200, tlsProbeState);
    }
    return reply(res, 404, "not found");
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed";
    if (message === "too large") return reply(res, 413, "too large");
    return reply(res, 500, message);
  }
}

// Minimal zip reader: central directory -> entries (stored or
// deflate). Extension zips are small (<=16MB/file cap).
function unzipInto(zip, target) {
  // End of central directory record.
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("invalid zip");
  const count = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  let totalUncompressed = 0;
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("invalid zip entry");
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const uncompressedSize = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const entryName = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (entryName.includes("..")) throw new Error(`invalid zip entry path ${entryName}`);
    if (uncompressedSize > MAX_EXTENSION_FILE) throw new Error("extension file exceeds size limit");
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_EXTENSION_TOTAL) {
      throw new Error("extension archive exceeds the uncompressed size limit");
    }
    // Local header (may carry different name/extra lengths).
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = zip.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8
      ? inflateRawSync(compressed)
      : Buffer.from(compressed);
    if (entryName.endsWith("/")) {
      mkdirSync(safeJoin(target, entryName) ?? target, { recursive: true });
    } else {
      const full = safeJoin(target, entryName);
      if (!full) throw new Error(`invalid zip entry path ${entryName}`);
      mkdirSync(dirname(full), { recursive: true });
      const fd = openSync(full, "w");
      try {
        writeSync(fd, data);
      } finally {
        closeSync(fd);
      }
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
}

// ----------------------------------------------------------------
// CDP TCP relay (9222 -> Chromium's loopback 9223)

function startCdpRelay() {
  const server = createTcpServer((client) => {
    const target = connect(CDP_TARGET.port, CDP_TARGET.host);
    client.on("error", () => target.destroy());
    target.on("error", () => client.destroy());
    client.pipe(target);
    target.pipe(client);
    client.on("close", () => target.destroy());
    target.on("close", () => client.destroy());
  });
  server.listen(CDP_LISTEN, "0.0.0.0");
  return server;
}

// ----------------------------------------------------------------
// Camera ingest (WS 6902): one binary message = one JPEG frame,
// latest-wins (a pending frame is replaced, counted dropped).

function startCamera() {
  createCameraSlot();
  const server = createServer((req, res) => {
    if (req.url === "/healthz") return reply(res, 200);
    reply(res, 404, "not found");
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (socket) => {
    socket.binaryType = "nodebuffer";
    let pending = null;
    let writing = false;
    const drain = () => {
      if (writing || pending === null) return;
      writing = true;
      const frame = pending;
      pending = null;
      setImmediate(() => {
        try {
          writeCameraFrame(frame);
        } catch {
          // Bad frame: drop it, keep the session alive.
        }
        writing = false;
        drain();
      });
    };
    socket.on("message", (data) => {
      pending = data;
      drain();
    });
  });
  server.listen(CAMERA_PORT, "0.0.0.0");
  return { server, wss };
}

// ----------------------------------------------------------------

function main() {
  mkdirSync(DATA, { recursive: true });
  const dataServer = createServer((req, res) => {
    void handleDataRequest(req, res);
  });
  dataServer.listen(9777, "0.0.0.0");
  startFrameProbe();
  startCdpRelay();
  if (CAMERA_ENABLED) startCamera();
  process.on("SIGTERM", () => {
    dataServer.close();
    process.exit(0);
  });
  // eslint-disable-next-line no-undef
  appendFileSync("/tmp/sidecar.log", `sidecar up pid=${process.pid}\n`);
}

main();
