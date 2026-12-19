// Fault-injection harness for the Firefox bridge.
//
// Standalone (node builtins + fetch + playwright-core for case 6). Assumes a bridge is
// already running at BRIDGE_URL (default http://127.0.0.1:9333) and that its
// Firefox identity-browser executable is available to the same host. Prints PASS/FAIL per
// case with timings, then a JSON summary; exits non-zero on any FAIL.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

const BRIDGE_URL = (process.env.BRIDGE_URL ?? "http://127.0.0.1:9333").replace(
  /\/+$/,
  "",
);
const BRIDGE_DATA_DIR = process.env.BRIDGE_DATA_DIR ?? "/data";
const CAMOUCAT_EXE = process.env.CAMOUCAT_EXE ?? "/opt/camoucat/camoucat";

async function call(method, pathname, body, timeoutMs = 30_000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${BRIDGE_URL}${pathname}`, {
      method,
      headers:
        body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, ok: res.ok, body: json };
  } finally {
    clearTimeout(timer);
  }
}

async function op(name, args = {}) {
  const res = await call("POST", "/op", { op: name, args });
  if (res.status !== 200 || !res.body || !("value" in res.body)) {
    throw new Error(
      `op ${name} failed: HTTP ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return res.body.value;
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const cases = [];

async function runCase(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - t0;
    console.log(`PASS ${name} (${ms} ms)${detail ? ` - ${detail}` : ""}`);
    cases.push({ name, ok: true, ms, detail });
  } catch (err) {
    const ms = Date.now() - t0;
    const message = String(err?.message ?? err);
    console.log(`FAIL ${name} (${ms} ms): ${message}`);
    cases.push({ name, ok: false, ms, error: message });
  }
}

// Best-effort reset so repeated harness runs start from idle.
try {
  await call("POST", "/close", {});
} catch {
  // bridge may not be reachable yet; case 1 reports it
}

await runCase("1-launch-health", async () => {
  const launched = await call("POST", "/launch", {});
  assert(
    launched.status === 200 && launched.body?.ok === true,
    `launch failed: HTTP ${launched.status} ${JSON.stringify(launched.body)}`,
  );
  const h = await call("GET", "/health");
  assert(h.status === 200, `health HTTP ${h.status}`);
  assert(h.body?.launched === true, `health launched=false: ${JSON.stringify(h.body)}`);
  assert(
    h.body?.browserAlive === true,
    `health browserAlive=false: ${JSON.stringify(h.body)}`,
  );
  assert(h.body?.playwright?.listening === true, `health playwright.listening=false: ${JSON.stringify(h.body)}`);
  return `launchMs=${launched.body.launchMs} tabs=${h.body.tabs}`;
});

await runCase("2-sequential-ops", async () => {
  const html =
    "<html><head><title>fault-harness</title></head><body><p>hello fault harness</p></body></html>";
  await op("navigate", { url: `data:text/html,${encodeURIComponent(html)}` });
  const latencies = [];
  const totalStart = Date.now();
  const kinds = ["evaluate", "page_text", "screenshot"];
  for (let i = 0; i < 200; i++) {
    const kind = kinds[i % kinds.length];
    const t0 = Date.now();
    let value;
    if (kind === "evaluate") {
      value = await op("evaluate", { expression: `1+${i}` });
      assert(value?.result === 1 + i, `evaluate mismatch at ${i}`);
    } else if (kind === "page_text") {
      value = await op("page_text", { max_chars: 200 });
      assert(typeof value === "string", `page_text not string at ${i}`);
    } else {
      value = await op("screenshot");
      assert(
        typeof value?.imageBase64 === "string" && value.imageBase64.length > 0,
        `screenshot empty at ${i}`,
      );
    }
    latencies.push(Date.now() - t0);
  }
  const totalMs = Date.now() - totalStart;
  latencies.sort((a, b) => a - b);
  const p95 =
    latencies[Math.min(latencies.length - 1, Math.ceil(0.95 * latencies.length) - 1)];
  return `ops=200 totalMs=${totalMs} p95Ms=${p95}`;
});

await runCase("3-tabs", async () => {
  let list = await op("tabs", { action: "list" });
  let tabs = list.tabs;
  while (tabs.length < 12) {
    list = await op("tabs", { action: "new" });
    tabs = list.tabs;
  }
  assert(tabs.length === 12, `expected 12 tabs after opening, got ${tabs.length}`);
  list = await op("tabs", { action: "list" });
  assert(
    list.tabs.length === 12,
    `list count mismatch: expected 12, got ${list.tabs.length}`,
  );
  const keep = tabs[0].tab_id;
  for (const tab of tabs.slice(1)) {
    list = await op("tabs", { action: "close", tab_id: tab.tab_id });
  }
  list = await op("tabs", { action: "list" });
  assert(
    list.tabs.length === 1,
    `expected 1 tab after closing others, got ${list.tabs.length}`,
  );
  assert(
    list.tabs[0].tab_id === keep,
    `kept tab mismatch: expected ${keep}, got ${list.tabs[0].tab_id}`,
  );
  return `opened to 12, closed to 1 (${keep})`;
});

await runCase("4-crash-recovery", async () => {
  let pids = [];
  try {
    const out = execFileSync("pgrep", ["-f", CAMOUCAT_EXE], {
      encoding: "utf8",
    });
    pids = out
      .split(/\s+/)
      .map((s) => Number(s))
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
  } catch (err) {
    if (err?.status !== 1) throw err;
  }
  assert(
    pids.length > 0,
    `no browser process found via pgrep -f ${CAMOUCAT_EXE}`,
  );
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      if (err?.code !== "ESRCH") throw err;
    }
  }

  const deadline = Date.now() + 15_000;
  let h;
  let crashed = false;
  while (Date.now() < deadline) {
    h = await call("GET", "/health");
    if (h.status === 200 && h.body?.browserAlive === false) {
      crashed = true;
      break;
    }
    await sleep(200);
  }
  assert(
    crashed,
    `browserAlive did not become false within 15s: ${JSON.stringify(h?.body)}`,
  );

  const errRes = await call("POST", "/op", {
    op: "evaluate",
    args: { expression: "1+1" },
  });
  assert(
    errRes.status >= 400 && errRes.body?.error,
    `expected op error after crash, got HTTP ${errRes.status} ${JSON.stringify(errRes.body)}`,
  );
  assert(
    errRes.status === 502 && errRes.body?.error === "browser crashed",
    `expected 502 browser crashed, got HTTP ${errRes.status} ${JSON.stringify(errRes.body)}`,
  );

  const relaunched = await call("POST", "/launch", {});
  assert(
    relaunched.status === 200 && relaunched.body?.ok === true,
    `recovery launch failed: HTTP ${relaunched.status} ${JSON.stringify(relaunched.body)}`,
  );
  const value = await op("evaluate", { expression: "1+1" });
  assert(value?.result === 2, `evaluate after recovery returned ${JSON.stringify(value)}`);
  return `killed=${pids.length} pids, relaunchMs=${relaunched.body.launchMs}`;
});

await runCase("5-blob-roundtrip", async () => {
  const marker = `fault-marker-${Date.now()}`;
  const payload = { config: { "veltab.faultMarker": marker } };
  const res = await call("PUT", "/blob", payload);
  assert(
    res.status === 200 && res.body?.ok === true,
    `PUT /blob failed: HTTP ${res.status} ${JSON.stringify(res.body)}`,
  );
  const got = await call("GET", "/blob");
  assert(
    got.status === 200,
    `GET /blob failed: HTTP ${got.status} ${JSON.stringify(got.body)}`,
  );
  assert(
    JSON.stringify(got.body) === JSON.stringify(payload),
    `GET /blob readback mismatch: ${JSON.stringify(got.body).slice(0, 200)}`,
  );
  const blobPath = path.join(BRIDGE_DATA_DIR, "camou-config.json");
  let fileCheck;
  try {
    const raw = await readFile(blobPath, "utf8");
    const parsed = JSON.parse(raw);
    assert(
      JSON.stringify(parsed) === JSON.stringify(payload),
      `blob file content mismatch: ${raw.slice(0, 200)}`,
    );
    fileCheck = "ok";
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "EACCES" || err?.code === "EPERM") {
      fileCheck = `skipped: ${err.code}`;
    } else {
      throw err;
    }
  }
  const applies = res.body?.appliesOnNextLaunch === true;
  return `fileCheck=${fileCheck} getReadback=ok appliesOnNextLaunch=${applies}`;
});

await runCase("6-external-playwright-client", async () => {
  const wsPort = Number(process.env.BRIDGE_WS_PORT ?? 9334);
  const wsEndpoint = `ws://127.0.0.1:${wsPort}/`;
  const { firefox } = await import("playwright-core");
  const external = await firefox.connect(wsEndpoint);
  try {
    const contexts = external.contexts();
    assert(contexts.length === 1, `expected exactly 1 context, got ${contexts.length}`);
    const ctx = contexts[0];
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    const markerA = `data:text/html,<title>ext-a</title><p>external A</p>`;
    await page.goto(markerA);
    // /op must see the same page/URL the external client drove
    const seen = await op("evaluate", { expression: "location.href" });
    assert(seen?.result === markerA, `/op sees ${JSON.stringify(seen?.result)}, external drove ${markerA}`);
    // and the external client must see what /op drives
    const markerB = `data:text/html,<title>ext-b</title><p>external B</p>`;
    await op("navigate", { url: markerB });
    assert(page.url() === markerB, `external sees ${page.url()}, /op drove ${markerB}`);
    return `contexts=1 sharedUrl=ok endpoint=${wsEndpoint}`;
  } finally {
    await external.close().catch(() => {});
  }
});

const summary = {
  ok: cases.every((c) => c.ok),
  bridgeUrl: BRIDGE_URL,
  cases,
};
await new Promise((resolve) => {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`, resolve);
});
process.exitCode = summary.ok ? 0 : 1;
