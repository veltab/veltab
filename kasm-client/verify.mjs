/*
 * Veltab fork checks for the KasmVNC web client.
 *
 * Run after any upstream replay (see UPSTREAM.md):
 *   node verify.mjs           — source checks
 *   node verify.mjs --dist    — also check the built dist/ output
 *
 * Asserts the three things our patches own:
 *  1. No Kasm branding survives in the pages (title, links, text).
 *  2. The embed postMessage seam with the console shell is intact.
 *  3. Every string still visible in the standalone player has a
 *     translation in each console locale dictionary, and no
 *     dictionary value mentions the upstream brand.
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(root, p), "utf8");
const failures = [];
const check = (ok, msg) => {
  if (!ok) failures.push(msg);
};

/* 1. Branding ---------------------------------------------------- */
for (const page of ["index.html", "screen.html"]) {
  const html = read(page);
  for (const bad of ["KasmVNC", "kasmweb.com", "368_kasm", "splash.jpg", "kasm_logo"]) {
    check(!html.includes(bad), `${page} still references ${bad}`);
  }
}
check(read("index.html").includes("<title>Veltab</title>"), "index.html title is not Veltab");
check(
  read("app/ui.js").includes('const PAGE_TITLE = "Veltab"'),
  "app/ui.js PAGE_TITLE is not Veltab (the connected tab title would brand upstream)",
);
// Server compatibility: the deployed KasmVNC server is 1.5.2
// (ADR-0054), the same protocol generation as this client, so the
// client sends its full native message set again. Until the server
// upgrade, six post-1.4.0 messages were gated off in core/rfb.js
// because the 1.4.0 server dropped the connection on unknown types
// (184 videoEncodersRequest, 185 keepAlive, 189
// latencyMeasurementRequest, 178 requestStats, 188 directMouseEvent,
// 193 touchEvent). The gates are gone; assert the native sends are
// present and no gate comment survives, so a future upstream replay
// cannot silently reintroduce one.
check(
  read("core/rfb.js").includes("RFB.messages.videoEncodersRequest(this._sock, this.videoCodecs);"),
  "core/rfb.js no longer sends videoEncodersRequest (msg 184) after ClientInit",
);
const rfbSrc = read("core/rfb.js");
for (const [write, label] of [
  ["buff[offset] = messages.msgTypeKeepAlive;", "keepAlive (msg 185)"],
  ["buff[offset] = messages.msgTypeLatencyMeasurement;", "latencyMeasurementRequest (msg 189)"],
  ["buff[offset]     = messages.msgTypeDirectMouseEvent;", "directMouseEvent (msg 188)"],
  ["buff[offset]     = messages.msgTypeTouchEvent;", "touchEvent (msg 193)"],
  ["buff[offset] = msgType; // msg-type", "requestStats (msg 178)"],
]) {
  check(rfbSrc.includes(write), `core/rfb.js lost the native wire write for ${label}`);
}
for (const gate of [
  "do not send keepAlive",
  "do not send latencyMeasurementRequest",
  "do not send requestStats",
  "do not send directMouseEvent",
  "do not send touchEvent",
  "do not send videoEncodersRequest",
]) {
  check(!rfbSrc.includes(gate), `core/rfb.js regained the VELTAB gate: ${gate}`);
}
check(
  read("index.html").includes("github.com/veltab/veltab/tree/main/kasm-client"),
  "index.html lost the MPL source link",
);
// Image decode race: imageRect must copy the receive-buffer view
// before async decode and must catch decode failures (an unhandled
// rejection becomes the fatal error overlay). See UPSTREAM.md
// "Local patches".
const displaySrc = read("core/display.js");
check(
  displaySrc.includes("const data = arr.slice();"),
  "core/display.js imageRect no longer copies the receive-buffer view before async decode",
);
check(
  displaySrc.includes("falling back to createImageBitmap"),
  "core/display.js imageRect lost the ImageDecoder failure fallback/catch",
);
// Frame-queue paint loss: a superseded frame's received rects are
// force-painted, never discarded unpainted, and the refresh seam
// flushes the queue before requesting a full frame (ADR-0052).
check(
  displaySrc.includes("Old frame force-painted before drop"),
  "core/display.js discards superseded frames unpainted again (lost rects are never re-sent)",
);
check(
  displaySrc.includes("flushQueuedFrames()"),
  "core/display.js lost Display.flushQueuedFrames (the refresh seam's queue flush)",
);
check(
  read("app/ui.js").includes("flushQueuedFrames()"),
  "app/ui.js refresh action no longer flushes the queued frames before requesting a full frame",
);
// Decode rect loss: every imageRect decode ends in the frame queue —
// via the ImageDecoder -> createImageBitmap -> HTMLImageElement
// fallback chain, or as a counted 'skip' rect on total failure —
// and a lost rect asks the server for a throttled full refresh
// (ADR-0053). A rect that never queues leaves its region unpainted
// until it happens to change.
check(
  displaySrc.includes("decodeViaImageElement"),
  "core/display.js imageRect lost the HTMLImageElement decode fallback stage",
);
check(
  displaySrc.includes("queueing as skip"),
  "core/display.js imageRect no longer queues undecodable rects as 'skip' (they would be lost silently)",
);
check(
  displaySrc.includes("_requestLossRefresh"),
  "core/display.js lost the throttled full-refresh request on rect loss",
);
// Primary-screen extent: viewportChangeSize is the one writer of
// screens[0].serverWidth/serverHeight that must also recompute
// x2/y2 (ADR-0055). Without it, a connection established under
// Scale = Original (resize=off) never passes through getScreenSize
// after ServerInit, keeps x2/y2 at 0, and _processRectScreens
// assigns zero screen locations to every rect not touching the
// top/left edge — the frame completes but paints nothing.
check(
  displaySrc.includes("vp.x2 = vp.x + vp.serverWidth;"),
  "core/display.js viewportChangeSize no longer maintains screens[0].x2 (rects would clip against a 0-width screen extent)",
);
check(
  displaySrc.includes("vp.y2 = vp.y + vp.serverHeight;"),
  "core/display.js viewportChangeSize no longer maintains screens[0].y2 (rects would clip against a 0-height screen extent)",
);

/* 2. postMessage seam --------------------------------------------- */
const ui = read("app/ui.js");
for (const action of [
  "clipboardsnd",
  "clipboardpaste",
  "clipboardreq",
  "clipboardres",
  "clipboardrx",
  "setvideoquality",
  "refresh",
  "connection_state",
  "disconnectrx",
  "stream_disconnect",
  "fullscreen",
  "terminate",
]) {
  check(ui.includes(`'${action}'`) || ui.includes(`"${action}"`), `app/ui.js lost seam action ${action}`);
}
// Stream-drop telemetry (ADR-0057): disconnectFinished reports a
// drop of an established stream to the parent shell exactly once
// (stream_disconnect, carrying the RFB close reason/code), so the
// shell can record it in the profile's operation stream. Without
// the report a dropped stream leaves no trace outside the frame.
check(
  ui.includes("reportDrop(true)") && ui.includes("reportDrop(false)"),
  "app/ui.js disconnectFinished no longer reports established-stream drops (stream_disconnect) to the shell",
);
check(ui.includes("case 'resize'") || ui.includes('case "resize"'), "app/ui.js lost seam action resize");

/* 3. Locale coverage ---------------------------------------------- */
// Strings the panel trim hides (Stream Quality + WebSocket
// sections and the game button) never render, so they need no
// translation; everything else visible in index.html must have
// one in each console locale.
let html = read("index.html");
html = html.replace(/<!--[\s\S]*?-->/g, "");
html = html.replace(/<script[\s\S]*?<\/script>/g, "");
html = html.replace(/<style[\s\S]*?<\/style>/g, "");
// Drop hidden blocks: the two veltab_hidden <li> sections and the
// game-mode button div (marked with the veltab_hidden class).
html = html.replace(/<li class="veltab_hidden">[\s\S]*?(?=<li|<\/ul>\s*<\/div>\s*<\/li>)/g, "");
html = html.replace(/<div class="noVNC_button_div[^>]*veltab_hidden"[\s\S]*?<\/div>/g, "");

const strings = new Set();
for (const m of html.matchAll(/>([^<>]+)</g)) {
  const t = m[1].trim();
  if (t && /[A-Za-z]/.test(t)) strings.add(t);
}
for (const m of html.matchAll(/(?:title|alt|placeholder)="([^"]+)"/g)) {
  const t = m[1].trim();
  if (t && /[A-Za-z]/.test(t)) strings.add(t);
}
// Not prose: key-combo fragments, brand name, and strings that
// only appear inside the still-hidden Stream Quality section.
const NOT_PROSE = new Set([
  "Veltab",
  "Ctrl+Shift+",
  "Streaming render mode",
  "Video quality:",
  "Video renderer:",
  "Keyframe interval (GOP):",
  "Static Width:",
  "Static Height:",
  "Bilinear",
  "Progressive Bilinear",
  "Nearest",
  "Canvas2D",
  "WebGL",
  "JPEG/WEBP (Images)",
  "Enable Latency Measurement",
  "Loading statistics...",
]);
const visible = [...strings].filter((s) => !NOT_PROSE.has(s));

for (const loc of ["de", "es", "ja", "ko", "ru", "zh_CN", "zh_TW"]) {
  const dict = JSON.parse(read(`app/locale/${loc}.json`));
  for (const s of visible) {
    check(s in dict, `${loc}.json missing translation for ${JSON.stringify(s)}`);
  }
  for (const [k, v] of Object.entries(dict)) {
    check(!String(v).includes("KasmVNC"), `${loc}.json value for ${JSON.stringify(k)} still brands KasmVNC`);
    check(!k.includes("KasmVNC"), `${loc}.json still keys on a KasmVNC string`);
  }
}

/* dist (optional) --------------------------------------------------- */
if (process.argv.includes("--dist")) {
  check(existsSync(join(root, "dist/index.html")), "dist/index.html missing — run npm run build first");
  if (existsSync(join(root, "dist/index.html"))) {
    const dist = read("dist/index.html");
    check(!dist.includes("KasmVNC"), "dist/index.html still brands KasmVNC");
    check(dist.includes("<title>Veltab</title>"), "dist/index.html title is not Veltab");
    // The built JS bundle must not carry the upstream brand in any
    // string literal (copyright headers are stripped by minify;
    // anything left is user-visible).
    const { readdirSync } = await import("node:fs");
    for (const f of readdirSync(join(root, "dist/assets"))) {
      if (f.endsWith(".js")) {
        check(
          !read(`dist/assets/${f}`).includes("KasmVNC"),
          `dist/assets/${f} still contains a KasmVNC string`,
        );
      }
    }
  }
}

if (failures.length) {
  console.error(`verify: ${failures.length} failure(s)`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("verify: all checks passed");
