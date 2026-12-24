// Production Firefox bridge.
//
// One Node process hosts one Firefox/Juggler persistent context
// and exposes Veltab's page-op surface in the same envelope as
// the hosted gateway's `page()` surface:
//   POST /op {op, args}  ->  {value} | {error}
//   POST /launch {...}   ->  {ok, launchMs}
//   POST /close          ->  {ok}
//   GET  /health         ->  {ok, launched, browserAlive, tabs, uptimeMs, rssMb}
//   GET  /blob           ->  <blob JSON> | 404 {error}
//   PUT  /blob           ->  {ok} | {ok, appliesOnNextLaunch}
//
// Ops are serialized because they share one active page. Identity blob access
// is serialized with launch so a blob PUT never races a launch's read/generate.
import { createServer } from "node:http";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

// Telemetry is hard-disabled before the upstream engine library is imported.
process.env.CAMOUCAT_TELEMETRY = "0";

// FONTCONFIG_FILE is a hard red line: the fingerprint environment owns font
// resolution, and a stale host value would leak host font configuration.
if ("FONTCONFIG_FILE" in process.env) {
  delete process.env.FONTCONFIG_FILE;
  console.warn(
    "bridge: FONTCONFIG_FILE was set in env; unsetting (font red line)",
  );
}

const { createRequire } = await import("node:module");
const coreBundle = createRequire(import.meta.url)("playwright-core/lib/coreBundle");
const { server: pwServer, remote: pwRemote } = coreBundle;
const { firefox: pwFirefox } = await import("playwright-core");
const { launchOptions, generateContextFingerprint } = await import(
  "camoucore/camoucat"
);
// Ordering matters: importing the engine library repoints fpgen's model directory to
// engine cache (setModelDir side effect in the upstream launcher
// paths module). fpgen-js must be imported and used only after the engine library.
const { ensureModel } = await import("fpgen-js");

const DATA_DIR = process.env.BRIDGE_DATA_DIR ?? "/data";
const PROFILE_DIR = path.join(DATA_DIR, "firefox-profile");
const BLOB_PATH = path.join(DATA_DIR, "camou-config.json");
const UPLOADS_DIR = process.env.BRIDGE_UPLOADS ?? path.join(DATA_DIR, "uploads");
const EXECUTABLE_PATH = process.env.CAMOUCAT_EXE ?? "/opt/camoucat/camoucat";
const PORT = Number(process.env.BRIDGE_PORT ?? 9333);
const WS_PORT = Number(process.env.BRIDGE_WS_PORT ?? 9334);
const BODY_LIMIT = 8 * 1024 * 1024;
const STARTED_AT = Date.now();

function log(message) {
  console.log(`${new Date().toISOString()} bridge: ${message}`);
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// Single promise-chain mutex: callers run strictly in arrival order.
let queue = Promise.resolve();
function serialized(fn) {
  const result = queue.then(fn);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

// Verbatim copy of the shared SNAPSHOT_JS (the snapshot op is an
// evaluate-injected script in both transports).
const SNAPSHOT_JS = `(() => {
  const els = [...document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[contenteditable="true"]')];
  const out = []; let ref = 0;
  for (const el of els) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none') continue;
    ref += 1; el.setAttribute('data-fp-ref', String(ref));
    out.push({ref, tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || undefined,
      role: el.getAttribute('role') || undefined,
      text: (el.innerText || el.value || '').trim().slice(0, 80) || undefined,
      placeholder: el.getAttribute('placeholder') || undefined,
      ariaLabel: el.getAttribute('aria-label') || undefined,
      href: el.href || undefined, disabled: !!el.disabled || undefined,
      checked: el.checked || undefined,
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2)});
    if (out.length >= 200) break;
  }
  return {url: location.href, title: document.title, elements: out};
})()`;

function targetSelector(args) {
  if (typeof args.ref === "number")
    return `[data-fp-ref="${Math.trunc(args.ref)}"]`;
  if (typeof args.selector === "string" && args.selector) return args.selector;
  return "";
}

const state = {
  context: null, // BrowserContext (persistent, client via loopback connect)
  pages: new Map(), // tab_id -> Page
  tabSeq: 0,
  activeTab: null,
  status: "idle", // idle | launched | crashed
  browserAlive: false,
  pwServer: null, // PlaywrightServer instance
  pwListening: false,
  loopbackBrowser: null, // client Browser from firefox.connect
  serverContext: null, // server-side context
};

function markCrashed(reason) {
  if (state.status !== "launched") return;
  state.status = "crashed";
  state.browserAlive = false;
  state.pages.clear();
  state.activeTab = null;
  log(`crash: ${reason}`);
}

function registerPage(page, ctx = state.context) {
  const id = `tab-${++state.tabSeq}`;
  state.pages.set(id, page);
  page.on?.("close", () => {
    if (state.pages.get(id) === page) state.pages.delete(id);
    if (state.activeTab === id) state.activeTab = null;
  });
  // A renderer crash means the browser is no longer trustworthy for this
  // profile session; the caller must relaunch (recovery path).
  page.on?.("crash", () => {
    if (state.context === ctx && state.pages.get(id) === page)
      markCrashed("page crashed");
  });
  return id;
}

function activePage(args) {
  if (typeof args?.tab_id === "string" && state.pages.has(args.tab_id))
    return state.pages.get(args.tab_id);
  if (state.activeTab && state.pages.has(state.activeTab))
    return state.pages.get(state.activeTab);
  const first = state.pages.values().next().value;
  if (!first) throw new Error("no page open");
  return first;
}

async function tabsList() {
  const tabs = [];
  for (const [id, page] of state.pages) {
    tabs.push({
      tab_id: id,
      title: await page.title().catch(() => ""),
      url: page.url(),
    });
  }
  return { tabs };
}

async function runPageOp(op, args = {}) {
  const page = ["tabs"].includes(op) ? null : activePage(args);
  switch (op) {
    case "screenshot": {
      const buf = await page.screenshot({ type: "jpeg", quality: 55 });
      return {
        imageBase64: buf.toString("base64"),
        mimeType: "image/jpeg",
      };
    }
    case "snapshot":
      return page.evaluate(SNAPSHOT_JS);
    case "evaluate":
      return { result: await page.evaluate(String(args.expression ?? "")) };
    case "page_text": {
      const max =
        typeof args.max_chars === "number" ? Math.trunc(args.max_chars) : 8000;
      return page.evaluate(
        `document.body ? document.body.innerText.slice(0, ${max}) : ''`,
      );
    }
    case "navigate": {
      const url = String(args.url ?? "");
      await page.goto(url, { waitUntil: "load", timeout: 20_000 });
      return { ok: true, url, title: await page.title() };
    }
    case "click": {
      let x = typeof args.x === "number" ? args.x : NaN;
      let y = typeof args.y === "number" ? args.y : NaN;
      const sel = targetSelector(args);
      if (sel) {
        const point = await page.evaluate((s) => {
          const el = document.querySelector(s);
          if (!el) return null;
          el.scrollIntoView({ block: "center" });
          const r = el.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }, sel);
        if (!point) throw new Error("element not found");
        x = point.x;
        y = point.y;
      }
      if (Number.isNaN(x) || Number.isNaN(y))
        throw new Error("ref, selector, or x/y required");
      await page.mouse.click(x, y);
      return { ok: true, url: page.url() };
    }
    case "type": {
      const sel = targetSelector(args);
      if (!sel) throw new Error("ref or selector required");
      const clear = args.clear === true;
      const focused = await page.evaluate(
        ([s, c]) => {
          const el = document.querySelector(s);
          if (!el) return false;
          el.scrollIntoView({ block: "center" });
          el.focus();
          if (c) {
            el.value = "";
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
          return true;
        },
        [sel, clear],
      );
      if (focused !== true) throw new Error("element not found");
      await page.keyboard.insertText(String(args.text ?? ""));
      if (args.submit === true) await page.keyboard.press("Enter");
      return { ok: true, url: page.url() };
    }
    case "scroll": {
      const sel = targetSelector(args);
      if (sel) {
        await page.evaluate((s) => {
          const el = document.querySelector(s);
          if (el) el.scrollIntoView({ block: "center" });
          return !!el;
        }, sel);
      } else {
        const dy = typeof args.dy === "number" && args.dy !== 0 ? args.dy : 600;
        await page.evaluate(`window.scrollBy(0, ${dy})`);
      }
      return { ok: true, scrollY: await page.evaluate("window.scrollY") };
    }
    case "input": {
      // Generic input primitives for PageDriver-style callers:
      // no page semantics here (no refs, selectors, or field
      // logic) — the caller resolves targets and composes the
      // sequence; the bridge only dispatches through Playwright,
      // so every event is trusted.
      const action = String(args.action ?? "");
      const coord = (v) =>
        typeof v === "number" && Number.isFinite(v) ? v : NaN;
      if (action === "mouse_move" || action === "mouse_click") {
        const x = coord(args.x);
        const y = coord(args.y);
        if (Number.isNaN(x) || Number.isNaN(y))
          throw new Error(`input ${action} needs x/y`);
        if (action === "mouse_move") await page.mouse.move(x, y);
        else await page.mouse.click(x, y);
      } else if (action === "mouse_wheel") {
        const deltaY = coord(args.delta_y);
        if (Number.isNaN(deltaY))
          throw new Error("input mouse_wheel needs delta_y");
        await page.mouse.wheel(coord(args.delta_x) || 0, deltaY);
      } else if (action === "key_press") {
        const key = String(args.key ?? "");
        if (!key) throw new Error("input key_press needs key");
        await page.keyboard.press(key);
      } else if (action === "insert_text") {
        await page.keyboard.insertText(String(args.text ?? ""));
      } else {
        throw new Error(`unknown input action ${action}`);
      }
      return { ok: true };
    }
    case "wait_for": {
      const timeout =
        typeof args.timeout_ms === "number"
          ? Math.min(Math.trunc(args.timeout_ms), 60_000)
          : 15_000;
      const expr =
        typeof args.selector === "string" && args.selector
          ? `!!document.querySelector(${JSON.stringify(args.selector)})`
          : `document.body && document.body.innerText.includes(${JSON.stringify(String(args.text ?? ""))})`;
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if ((await page.evaluate(expr).catch(() => false)) === true)
          return { ok: true, found: true };
        await new Promise((r) => setTimeout(r, 500));
      }
      return { ok: false, found: false, timeout_ms: timeout };
    }
    case "upload": {
      const filename = String(args.filename ?? "").split("/").pop() ?? "";
      if (!filename) throw new Error("filename required");
      const selector =
        typeof args.selector === "string" && args.selector
          ? args.selector
          : typeof args.ref === "number"
            ? `[data-fp-ref="${Math.trunc(args.ref)}"]`
            : 'input[type="file"]';
      // The agent stages files into the container and passes the full
      // staged path; the bridge reads THAT file (the bench bridge's
      // uploads-root + basename resolution is superseded). Containment:
      // the path must resolve inside UPLOADS_DIR — the bridge never
      // reads arbitrary container paths on a caller's say-so. Without
      // args.path, fall back to UPLOADS_DIR/<basename(filename)>.
      let staged;
      if (typeof args.path === "string" && args.path !== "") {
        const root = path.resolve(UPLOADS_DIR);
        const resolved = path.resolve(args.path);
        if (resolved !== root && !resolved.startsWith(root + path.sep))
          throw new Error(`upload path outside uploads root: ${args.path}`);
        staged = resolved;
      } else {
        staged = path.join(UPLOADS_DIR, filename);
      }
      const loc = page.locator(selector);
      if ((await loc.count()) === 0)
        throw new Error(`file input not found: ${selector}`);
      await loc.first().setInputFiles(staged);
      return {
        ok: true,
        filename,
        ...(typeof args.size === "number" ? { size: args.size } : {}),
      };
    }
    case "tabs": {
      const action = String(args.action ?? "list");
      if (action === "new") {
        const url = typeof args.url === "string" ? args.url : "about:blank";
        const p = await state.context.newPage();
        const id = registerPage(p);
        state.activeTab = id;
        if (url !== "about:blank")
          await p.goto(url, { waitUntil: "load", timeout: 20_000 }).catch(() => {});
      } else if (action === "close") {
        const p = state.pages.get(String(args.tab_id ?? ""));
        if (p) await p.close();
      } else if (action === "activate") {
        const p = state.pages.get(String(args.tab_id ?? ""));
        if (p) {
          await p.bringToFront();
          state.activeTab = String(args.tab_id);
        }
      }
      return tabsList();
    }
    default:
      throw new Error(`unknown page op ${op}`);
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mapOs(value) {
  const v = String(value ?? "").toLowerCase();
  if (v === "macos" || v === "mac") return "macos";
  if (v === "linux") return "linux";
  if (v === "windows") return "windows";
  return "windows";
}

function parseProxy(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw httpError(400, "invalid proxy url");
  }
  const proxy = { server: `${url.protocol}//${url.host}` };
  if (url.username) proxy.username = decodeURIComponent(url.username);
  if (url.password) proxy.password = decodeURIComponent(url.password);
  return proxy;
}

// The blob is the full generateContextFingerprint return value (with a
// `config` field). A flat config dict (keys containing "." or ":") written
// directly is also accepted.
function extractConfig(blob) {
  if (isPlainObject(blob)) {
    if (isPlainObject(blob.config)) return blob.config;
    const keys = Object.keys(blob);
    if (keys.some((k) => k.includes(".") || k.includes(":"))) return blob;
  }
  return blob;
}

async function loadBlob() {
  try {
    const raw = await readFile(BLOB_PATH, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

async function writeBlobAtomic(blob) {
  await mkdir(DATA_DIR, { recursive: true });
  const tmp = `${BLOB_PATH}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, JSON.stringify(blob, null, 2));
  await rename(tmp, BLOB_PATH);
}

const DOWNLOAD_PREFS = {
  "browser.download.folderList": 2,
  "browser.download.useDownloadDir": true,
  "browser.helperApps.neverAsk.saveToDisk":
    "application/pdf,application/octet-stream,application/zip,application/x-compressed,application/x-zip-compressed,text/csv,text/plain,image/jpeg,image/png,application/msword,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "pdfjs.disabled": true,
};

// The desktop the browser window lives on, from the container's SCREEN
// env ("WxHx24", the Xvnc geometry the entrypoint starts). Without an
// explicit viewport Playwright sizes the window to its 1280x720 default,
// leaving it floating unmaximized on the desktop no matter what size the
// desktop is; an explicit viewport makes Juggler size the window to the
// desktop instead. This is the physical display size, not an identity
// value: the persona screen in the fingerprint config intentionally
// differs and must not be used here. Returns undefined when SCREEN is
// missing or malformed, keeping the previous launch behavior.
function desktopViewport() {
  const match = /^(\d+)x(\d+)(?:x\d+)?$/.exec(process.env.SCREEN ?? "");
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width <= 0 || height <= 0) return undefined;
  return { width, height };
}

function toServerLaunchOptions(raw) {
  const opts = { ...raw };
  delete opts.persistent_context;
  delete opts.user_data_dir;
  delete opts.userDataDir;
  if (opts.env && !Array.isArray(opts.env)) {
    opts.env = Object.entries(opts.env).map(([name, value]) => ({ name, value: String(value) }));
  }
  return opts;
}

function attachCrashHandlers(context) {
  const onGone = (reason) => {
    if (state.context === context) markCrashed(reason);
  };
  try {
    context.on?.("disconnected", () => onGone("context disconnected"));
  } catch {
    // older wrapper without event support
  }
  try {
    context.on?.("close", () => onGone("context closed unexpectedly"));
  } catch {
    // older wrapper without event support
  }
  try {
    const browser =
      typeof context.browser === "function" ? context.browser() : null;
    if (browser && browser !== context) {
      browser.on?.("disconnected", () => onGone("browser disconnected"));
    }
  } catch {
    // persistent contexts may not expose browser()
  }
}

async function closeContext() {
  state.context = null;
  state.status = "idle";
  state.browserAlive = false;
  state.pages.clear();
  state.activeTab = null;
  if (state.loopbackBrowser) {
    try { await state.loopbackBrowser.close(); } catch {}
    state.loopbackBrowser = null;
  }
  if (state.pwServer) {
    try { await state.pwServer.close(); } catch {}
    state.pwServer = null;
  }
  state.pwListening = false;
  state.serverContext = null;
  // A killed browser can leave stale Firefox singleton lock files behind;
  // remove them so the next launch from the same profile succeeds.
  for (const name of ["lock", ".parentlock", "parent.lock"]) {
    try {
      await unlink(path.join(PROFILE_DIR, name));
    } catch {
      // absent or unremovable; harmless
    }
  }
}

async function launch(opts = {}) {
  if (state.status === "launched")
    throw httpError(409, "already launched");
  if (state.status === "crashed") {
    // Recovery path: discard the dead context and stale locks, then launch a
    // fresh browser from the same profile directory and identity blob.
    log("launch: recovering from crashed state");
    await closeContext();
  }

  const t0 = Date.now();
  await mkdir(DATA_DIR, { recursive: true });
  await mkdir(PROFILE_DIR, { recursive: true });
  await mkdir(path.join(DATA_DIR, "Downloads"), { recursive: true });

  const os = mapOs(opts.os ?? process.env.FINGERPRINT_PLATFORM);

  let blob = await loadBlob();
  if (!blob) {
    const genOpts = { os };
    if (process.env.TIMEZONE) genOpts.timezone = process.env.TIMEZONE;
    if (process.env.LANG_CODE) genOpts.locale = process.env.LANG_CODE;
    // generateContextFingerprint requires the fpgen model to be installed.
    // The engine ensures it internally, but this pre-generation path runs
    // first, so a fresh HOME fails every first launch with ModelNotInstalled
    // unless the model is ensured here.
    await ensureModel();
    blob = await generateContextFingerprint(genOpts);
    await writeBlobAtomic(blob);
    log(`blob generated and persisted to ${BLOB_PATH}`);
  }
  const config = extractConfig(blob);

  const firefoxUserPrefs = {
    "browser.download.dir": path.join(DATA_DIR, "Downloads"),
    ...DOWNLOAD_PREFS,
    ...(isPlainObject(opts.firefoxUserPrefs) ? opts.firefoxUserPrefs : {}),
  };

  const launchOpts = {
    persistent_context: true,
    user_data_dir: PROFILE_DIR,
    executable_path: EXECUTABLE_PATH,
    headless: false,
    os,
    geoip: false,
    config,
    firefox_user_prefs: firefoxUserPrefs,
    main_world_eval: true,
  };
  const proxy = parseProxy(opts.proxy);
  if (proxy) launchOpts.proxy = proxy;
  // Not a Camoucat option: launchOptions() passes unknown keys through
  // verbatim, so this reaches launchPersistentContext as the Playwright
  // viewport and sizes the window to the desktop (see desktopViewport).
  const viewport = desktopViewport();
  if (viewport) launchOpts.viewport = viewport;

  const rawOpts = await launchOptions(launchOpts);
  const userDataDir = rawOpts.user_data_dir ?? rawOpts.userDataDir ?? PROFILE_DIR;
  const serverOpts = toServerLaunchOptions(rawOpts);
  const pw = pwServer.createPlaywright({ sdkLanguage: "javascript" });
  const serverContext = await pw.firefox.launchPersistentContext(pwServer.nullProgress, userDataDir, serverOpts);
  const serverBrowser = serverContext._browser;
  if (!serverBrowser) throw new Error("playwright server launch returned no browser");
  const srv = new pwRemote.PlaywrightServer({ mode: "launchServerShared", preLaunchedBrowser: serverBrowser, path: "/", maxConnections: 3 });
  let loopbackBrowser;
  let context;
  try {
    const wsEndpoint = await srv.listen(WS_PORT, "0.0.0.0");
    loopbackBrowser = await pwFirefox.connect(wsEndpoint);
    context = loopbackBrowser.contexts()[0];
    if (!context) throw new Error("loopback connect returned no context");
  } catch (err) {
    await srv.close().catch(() => {});
    throw err;
  }
  state.pwServer = srv;
  state.loopbackBrowser = loopbackBrowser;
  state.serverContext = serverContext;
  state.pwListening = true;
  state.context = context;
  state.status = "launched";
  state.browserAlive = true;
  state.pages.clear();
  state.tabSeq = 0;
  state.activeTab = null;
  attachCrashHandlers(context);
  try { serverContext.on?.("close", () => { if (state.serverContext === serverContext) markCrashed("server context closed"); }); } catch {}

  const pages = context.pages();
  if (pages.length) {
    state.activeTab = registerPage(pages[0]);
    for (const extra of pages.slice(1)) registerPage(extra);
  }

  const rawStartUrl =
    typeof opts.startUrl === "string" && opts.startUrl !== ""
      ? opts.startUrl
      : process.env.START_URL;
  if (
    typeof rawStartUrl === "string" &&
    rawStartUrl !== "" &&
    rawStartUrl !== "about:blank"
  ) {
    const page =
      state.pages.get(state.activeTab) ?? state.pages.values().next().value;
    if (page) {
      await page
        .goto(rawStartUrl, { waitUntil: "load", timeout: 20_000 })
        .catch(() => {});
    }
  }

  const launchMs = Date.now() - t0;
  log(`launched in ${launchMs}ms (os=${os}, pages=${state.pages.size})`);
  log(`playwright server listening on 0.0.0.0:${WS_PORT}`);
  return { ok: true, launchMs };
}

// Browser version for /health, read once from the application.ini
// beside the executable (Firefox layout: `Version=` under [App]).
// Optional by contract: when unreadable the field is simply absent
// and callers fall back to the engine name.
let browserVersionCache;
async function browserVersion() {
  if (browserVersionCache !== undefined) return browserVersionCache;
  try {
    const ini = await readFile(
      path.join(path.dirname(EXECUTABLE_PATH), "application.ini"),
      "utf8",
    );
    const m = ini.match(/^Version\s*=\s*(.+)$/m);
    browserVersionCache = m ? m[1].trim() : null;
  } catch {
    browserVersionCache = null;
  }
  return browserVersionCache;
}

async function health() {
  const launched = state.status !== "idle";
  const browserAlive = state.status === "launched" && state.browserAlive;
  const version = await browserVersion();
  return {
    ok: !launched || browserAlive,
    launched,
    browserAlive,
    tabs: state.pages.size,
    uptimeMs: Date.now() - STARTED_AT,
    rssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
    playwright: { listening: state.pwListening },
    ...(version ? { browserVersion: version } : {}),
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        done = true;
        req.resume();
        reject(httpError(413, "request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw httpError(400, "invalid json");
  }
}

const server = createServer(async (req, res) => {
  const send = (code, obj) => {
    if (res.writableEnded) return;
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  const method = req.method ?? "";
  const pathname = (req.url ?? "").split("?")[0];

  try {
    if (method === "GET" && pathname === "/health") {
      return send(200, await health());
    }

    if (method === "GET" && pathname === "/blob") {
      // Read-only readback of the persisted identity blob (the body is the
      // blob itself, no envelope). Never launches the browser. Not queued:
      // blob writes are atomic renames, so a concurrent read sees either the
      // old or the new complete file.
      const blob = await loadBlob();
      if (!blob) return send(404, { error: "blob not found" });
      return send(200, blob);
    }

    if (method === "PUT" && pathname === "/blob") {
      await serialized(async () => {
        const json = await readJson(req);
        if (!isPlainObject(json)) {
          send(400, { error: "blob must be a JSON object" });
          return;
        }
        await writeBlobAtomic(json);
        const appliesOnNextLaunch = state.status !== "idle";
        log(
          `blob written to ${BLOB_PATH}${appliesOnNextLaunch ? " (applies on next launch)" : ""}`,
        );
        send(
          200,
          appliesOnNextLaunch
            ? { ok: true, appliesOnNextLaunch: true }
            : { ok: true },
        );
      });
      return;
    }

    if (method === "POST" && pathname === "/launch") {
      await serialized(async () => {
        const json = await readJson(req);
        try {
          send(200, await launch(json));
        } catch (err) {
          const status = err?.status ?? 500;
          if (status >= 500)
            log(`launch error: ${String(err).slice(0, 300)}`);
          send(status, { error: String(err?.message ?? err).slice(0, 300) });
        }
      });
      return;
    }

    if (method === "POST" && pathname === "/close") {
      await serialized(async () => {
        await readJson(req);
        const was = state.status;
        await closeContext();
        if (was !== "idle") log("closed");
        send(200, { ok: true });
      });
      return;
    }

    if (method === "POST" && pathname === "/op") {
      await serialized(async () => {
        const json = await readJson(req);
        if (state.status === "crashed") {
          return send(502, { error: "browser crashed" });
        }
        if (state.status !== "launched" || !state.context) {
          return send(409, { error: "profile not running" });
        }
        try {
          const value = await runPageOp(json.op, json.args ?? {});
          send(200, { value });
        } catch (err) {
          const message = String(err).slice(0, 300);
          log(`op error: ${message}`);
          send(502, { error: message });
        }
      });
      return;
    }

    return send(404, { error: "not found" });
  } catch (err) {
    const status = err?.status ?? 500;
    send(status, { error: String(err?.message ?? err).slice(0, 300) });
  }
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`received ${signal}; closing context`);
  try {
    await serialized(() => closeContext());
  } catch {
    // best-effort shutdown
  }
  server.close();
  process.exit(0);
}
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

server.listen(PORT, "0.0.0.0", () => {
  log(`listening on 0.0.0.0:${PORT}`);
});
