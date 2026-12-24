/**
 * Boot-path smoke for dialog deep links (ADR-0045).
 *
 * The unit harness renders with renderToString — no DOM, no
 * effects — so it cannot observe whether a cold-loaded
 * /browsers/<id>/<dialog-view> actually opens its dialog in a
 * real browser against the built console. That blind spot let a
 * broken build pass every gate twice (the state was synchronized
 * by effects whose failure only a live boot exposes). This script
 * closes it: it drives headless Chrome over CDP against a running
 * server that serves the built dist (VELTAB_WEB_DIST), exactly
 * the way the server image serves it.
 *
 * Expects: the server already running (the CI integration job
 * starts it), ADMIN_PASSWORD in the environment. Creates one
 * scratch profile and deletes it afterwards.
 *
 * Env: SMOKE_BASE_URL (default http://127.0.0.1:8080),
 * CHROME_BIN (default google-chrome), CDP_PORT (default 9333).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:8080";
const PASSWORD = process.env.ADMIN_PASSWORD;
const CHROME = process.env.CHROME_BIN ?? "google-chrome";
const CDP_PORT = Number(process.env.CDP_PORT ?? 9333);

if (!PASSWORD) {
  console.error("ADMIN_PASSWORD is required");
  process.exit(2);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function login(): Promise<string> {
  const res = await fetch(`${BASE}/v1/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("login returned no session cookie");
  return setCookie.split(";")[0]!;
}

async function createProfile(cookie: string): Promise<string> {
  const res = await fetch(`${BASE}/v1/profiles`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      displayName: "deeplink-smoke",
      timezone: "UTC",
      language: "en",
    }),
  });
  if (!res.ok) throw new Error(`profile create failed: ${res.status}`);
  const body = (await res.json()) as { id?: string; profile?: { id?: string } };
  const id = body.id ?? body.profile?.id;
  if (!id) throw new Error("profile create returned no id");
  return id;
}

async function deleteProfile(cookie: string, id: string): Promise<void> {
  await fetch(`${BASE}/v1/profiles/${id}`, {
    method: "DELETE",
    headers: { cookie },
  }).catch(() => {});
}

interface Cdp {
  call(method: string, params?: Record<string, unknown>): Promise<any>;
  evaluate<T>(expression: string): Promise<T>;
}

async function connectCdp(wsUrl: string): Promise<Cdp> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("CDP websocket failed"));
  });
  let seq = 0;
  const pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >();
  ws.onmessage = (event) => {
    const msg = JSON.parse(String(event.data));
    if (typeof msg.id !== "number") return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
    else entry.resolve(msg.result ?? {});
  };
  const call = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async <T>(expression: string): Promise<T> => {
    const result = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `evaluate failed: ${JSON.stringify(result.exceptionDetails).slice(0, 200)}`,
      );
    }
    return result.result?.value as T;
  };
  return { call, evaluate };
}

const DIALOG_PROBE = `(() => {
  const ds = [...document.querySelectorAll('[role="dialog"]')]
    .filter((d) => d.getClientRects().length > 0);
  return {
    count: ds.length,
    text: ds.length ? (ds[0].innerText || "").slice(0, 60) : "",
    settled: document.body
      ? document.body.innerText.includes("deeplink-smoke")
      : false,
  };
})()`;

async function waitForDialog(
  cdp: Cdp,
  want: number,
  timeoutMs: number,
): Promise<{ count: number; text: string }> {
  const deadline = Date.now() + timeoutMs;
  let last = { count: -1, text: "" };
  while (Date.now() < deadline) {
    const probe = await cdp.evaluate<{ count: number; text: string }>(
      DIALOG_PROBE,
    );
    last = probe;
    if (probe.count === want) return probe;
    await sleep(500);
  }
  return last;
}

async function main(): Promise<void> {
  const cookie = await login();
  const [name, value] = cookie.split(/=(.*)/s).filter((_, i) => i < 2);
  const profileId = await createProfile(cookie);
  console.log(`scratch profile: ${profileId}`);
  const userDataDir = mkdtempSync(join(tmpdir(), "deeplink-smoke-"));
  const chrome = Bun.spawn(
    [
      CHROME,
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  const failures: string[] = [];
  try {
    let wsUrl = "";
    for (let i = 0; i < 60 && !wsUrl; i++) {
      try {
        const targets = (await (
          await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)
        ).json()) as { type: string; webSocketDebuggerUrl?: string }[];
        wsUrl = targets.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
      } catch {
        await sleep(500);
      }
    }
    if (!wsUrl) throw new Error("headless Chrome did not come up");
    const cdp = await connectCdp(wsUrl);
    await cdp.call("Network.enable");
    await cdp.call("Network.setCookie", {
      name,
      value,
      domain: new URL(BASE).hostname,
      path: "/",
    });
    await cdp.call("Page.enable");

    const detail = `${BASE}/browsers/${profileId}`;
    for (const view of ["snapshots", "vault", "extensions", "logs"]) {
      await cdp.call("Page.navigate", { url: `${detail}/${view}` });
      const probe = await waitForDialog(cdp, 1, 20_000);
      if (probe.count === 1) {
        console.log(`PASS /${view}: dialog open (${probe.text.slice(0, 40)})`);
      } else {
        failures.push(
          `/${view}: expected 1 dialog, got ${probe.count}`,
        );
        console.log(`FAIL /${view}: dialog count ${probe.count}`);
      }
    }
    await cdp.call("Page.navigate", { url: detail });
    const bare = await waitForDialog(cdp, 0, 20_000);
    if (bare.count === 0) console.log("PASS bare detail: no dialog");
    else {
      failures.push(`bare detail: expected 0 dialogs, got ${bare.count}`);
      console.log(`FAIL bare detail: dialog count ${bare.count}`);
    }
    await cdp.call("Page.navigate", { url: `${detail}/assets` });
    const assets = await waitForDialog(cdp, 0, 20_000);
    const selectedTab = await cdp.evaluate<string>(
      `(() => { const t = [...document.querySelectorAll('[role="tab"]')]
        .find((x) => x.getAttribute('aria-selected') === 'true');
        return t ? (t.innerText || '') : ''; })()`,
    );
    if (assets.count === 0 && selectedTab.includes("Assets")) {
      console.log("PASS /assets: tab selected, no dialog");
    } else {
      failures.push(
        `/assets: dialogs=${assets.count} selectedTab=${selectedTab}`,
      );
      console.log(
        `FAIL /assets: dialogs=${assets.count} selectedTab=${selectedTab}`,
      );
    }
  } finally {
    chrome.kill();
    await deleteProfile(cookie, profileId);
  }
  if (failures.length) {
    console.error(`deep-link smoke FAILED: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("deep-link smoke: all cases passed");
}

await main();
