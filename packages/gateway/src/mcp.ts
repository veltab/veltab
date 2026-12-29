/**
 * The MCP endpoint (Streamable HTTP), identical tool surface in
 * both editions (contract MCP_TOOLS). Lifecycle tools dispatch to
 * the shared BrowserService; page operations go through the
 * engine's PageDriver (CDP for chromium, the in-image bridge for
 * firefox), so every page tool works on both engines and input
 * always takes the driver's trusted path. While a human lease
 * is held, page operations are refused (the lease semantics),
 * naming the holder class only.
 */

import { Hono } from "hono";
import { MCP_TOOLS } from "@veltab/contract";
import type { BrowserHost } from "@veltab/host";
import {
  bridgePageDriver,
  cdpPageDriver,
  connectSidecarData,
  type Channel,
  type PageDriver,
} from "@veltab/host";
import type { BrowserService, ProfileRecord } from "@veltab/browser";
import { profileAllowed } from "./scope";
import type { GatewayIdentity } from "./index";
import type { VaultCaller } from "./vault";

export interface McpDeps {
  service: BrowserService;
  host: BrowserHost;
  /** MCP callers must be admin/API-key principals. */
  identify(request: Request): Promise<GatewayIdentity>;
  /** Absolute origin for endpoint URLs. */
  baseUrl: string;
  /** Edition-signed takeover URL builder (absolute). */
  takeoverUrl(record: ProfileRecord, mode: "watch" | "control"): Promise<string>;
  /** Edition-proxied CDP endpoint (defaults to {baseUrl}/cdp/{id}). */
  cdpUrl?(recordId: string): Promise<string>;
  /** Edition-served Playwright (Juggler) endpoint URL (firefox). */
  playwrightUrl?(recordId: string): Promise<string>;
  /**
   * Page-driver factory seam: binds a PageDriver to a profile's
   * live automation channel. Defaults to the per-engine host
   * factories (cdpPageDriver for chromium, bridgePageDriver for
   * firefox); tests substitute recording fakes per engine.
   */
  pageDriver?(
    engine: "chromium" | "firefox",
    channel: Channel,
    tabId: string,
  ): Promise<PageDriver>;
  /** Arbitrary-proxy exit detection (open-source surface). */
  geoDetect?(proxy: string | null): Promise<{
    ip?: string;
    country?: string;
    city?: string;
    timezone?: string;
    lang?: string;
  }>;
  /**
   * Proxy-library listing for veltab_list_proxies: the same wire
   * shape as GET /v1/proxies. Editions without a proxy library
   * omit the port and the tool answers supported:false.
   */
  listProxies?: () => Promise<unknown>;
  /**
   * Secure store tools (both editions). The implementation is
   * the shared VaultService (or an adapter onto it): the ask
   * gate and reveal auditing are enforced inside, with MCP
   * callers always treated as agent-channel callers.
   */
  vault?: {
    listEntries(caller: VaultCaller, q?: string): Promise<
      { id: string; site: string; username: string; agentPermission?: "auto" | "ask" | null }[]
    >;
    revealPassword(caller: VaultCaller, entryId: string): Promise<string>;
  };
}

interface JsonRpcRequest {
  id?: number | string | null;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

function textResult(value: unknown, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function rpcError(id: JsonRpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id };
}

const PROTOCOL_VERSION = "2025-03-26";

export function mcpRoutes(deps: McpDeps): Hono {
  const app = new Hono();

  app.post("/mcp", async (context) => {
    const identity = await deps.identify(context.req.raw);
    if (identity.role !== "admin") {
      return context.json(
        {
          jsonrpc: "2.0",
          error: { code: -32000, message: "MCP requires admin or API key" },
          id: null,
        },
        403,
      );
    }
    const rpc = (await context.req.raw.json().catch(() => null)) as JsonRpcRequest | null;
    if (!rpc || typeof rpc.method !== "string") {
      return context.json(rpcError(null, -32600, "invalid request"), 400);
    }
    const reply = await handleRpc(rpc, deps, identity);
    if (reply instanceof Response) return reply;
    return context.json(reply);
  });

  // No server-initiated stream: GET is refused per the Streamable
  // HTTP contract (clients poll tools/call instead).
  app.get("/mcp", (context) => context.text("", 405));
  app.delete("/mcp", (context) => context.text("", 405));

  return app;
}

async function handleRpc(
  rpc: JsonRpcRequest,
  deps: McpDeps,
  identity: GatewayIdentity,
): Promise<unknown | Response> {
  switch (rpc.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id: rpc.id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "veltab", version: "2.0.0" },
        },
      };
    case "notifications/initialized":
      return new Response(null, { status: 202 });
    case "ping":
      return { jsonrpc: "2.0", id: rpc.id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id: rpc.id, result: { tools: MCP_TOOLS } };
    case "tools/call": {
      const name = rpc.params?.name ?? "";
      const args = rpc.params?.arguments ?? {};
      try {
        return {
          jsonrpc: "2.0",
          id: rpc.id,
          result: await callTool(name, args, deps, identity),
        };
      } catch (error) {
        return {
          jsonrpc: "2.0",
          id: rpc.id,
          result: textResult(
            error instanceof Error ? error.message : "tool failed",
            true,
          ),
        };
      }
    }
    default:
      return rpcError(rpc.id, -32601, `method not found: ${rpc.method}`);
  }
}

/** Tools whose `id` argument is not a profile id (or that take none). */
const UNSCOPED_TOOLS = new Set([
  "veltab_list_profiles",
  "veltab_create_profile",
  "veltab_geo",
  "veltab_list_proxies",
  "veltab_list_vault_entries",
  "veltab_reveal_vault_entry",
]);

async function callTool(
  name: string,
  args: Record<string, unknown>,
  deps: McpDeps,
  identity: GatewayIdentity,
): Promise<ReturnType<typeof textResult>> {
  const { service } = deps;
  const holder = identity.actor;
  // MCP is an agent channel: secure store callers are always
  // API-key class, so "ask" entries refuse reveal here.
  const vaultCaller: VaultCaller = {
    actor: identity.actor,
    canOperate: identity.canOperate,
    viaApiKey: true,
  };
  const id = String(args["id"] ?? "");
  if (!UNSCOPED_TOOLS.has(name) && id && !profileAllowed(identity, id)) {
    throw new Error("This API key is not scoped to that browser.");
  }
  const str = (key: string): string => String(args[key] ?? "");
  const num = (key: string): number | undefined =>
    args[key] === undefined ? undefined : Number(args[key]);

  const requireProfile = async (): Promise<ProfileRecord> => {
    const record = await service.get(id);
    if (!record) throw new Error(`profile ${id} not found`);
    return record;
  };

  /** The live automation channel + engine for page operations. */
  const automation = async (): Promise<{
    engine: "chromium" | "firefox";
    channel: Channel;
  }> => {
    const snapshot = service.lease.snapshot(id);
    if (snapshot.controller === "human") {
      throw new Error(
        `human lease held (${snapshot.holder ?? "another holder"}); page operations paused`,
      );
    }
    service.leases.automationSeen(id);
    const record = await requireProfile();
    const status = await service.status(record.id);
    if (!status.running) throw new Error("profile is not running");
    const engine = (record.engine === "" ? "chromium" : record.engine) as
      | "chromium"
      | "firefox";
    const serviceName = engine === "firefox" ? "bridgeHttp" : "cdp";
    return { engine, channel: await deps.host.runtime.connect(`fp-${record.id}`, serviceName) };
  };

  /**
   * Bind a PageDriver to the profile's page (tab_id selects the
   * target) and run fn against it; the driver is closed either
   * way. Engine selection happens here and only here: chromium
   * rides CDP, firefox the in-image bridge — the page tools
   * below are engine-neutral and return identical shapes.
   */
  const withDriver = async <T>(
    fn: (driver: PageDriver) => Promise<T>,
  ): Promise<T> => {
    const { engine, channel } = await automation();
    const tabId = args["tab_id"] !== undefined ? str("tab_id") : "";
    const driver = deps.pageDriver
      ? await deps.pageDriver(engine, channel, tabId)
      : engine === "firefox"
        ? bridgePageDriver(channel, tabId)
        : await cdpPageDriver(channel, tabId);
    try {
      return await fn(driver);
    } finally {
      driver.close();
    }
  };

  switch (name) {
    case "veltab_list_profiles": {
      const statuses = await service.statuses();
      return textResult(
        statuses
          .filter((status) => profileAllowed(identity, status.record.id))
          .map((status) => ({
          id: status.record.id,
          name: status.record.displayName,
          running: status.running,
          ready: status.ready,
          controller: status.lease.controller,
          engine: status.record.engine === "" ? "chromium" : status.record.engine,
          })),
      );
    }
    case "veltab_create_profile": {
      const record = await service.create({
        displayName: str("name"),
        timezone: str("timezone") || "auto",
        language: str("language") || str("lang") || "auto",
        proxyUri: args["proxy"] !== undefined ? str("proxy") : undefined,
        engine: args["engine"] !== undefined ? str("engine") : undefined,
        tags: Array.isArray(args["tags"]) ? (args["tags"] as string[]).map(String) : [],
        startUrl: args["startUrl"] !== undefined ? str("startUrl") : undefined,
        seed: args["seed"] !== undefined ? num("seed") : undefined,
        start: Boolean(args["start"]),
      });
      return textResult({ id: record.id, name: record.displayName, seed: record.seed });
    }
    case "veltab_start_profile": {
      await requireProfile();
      if (args["startUrl"] !== undefined && str("startUrl")) {
        await service.update(id, { startUrl: str("startUrl") });
      }
      await service.start(id);
      return textResult({ started: true });
    }
    case "veltab_stop_profile": {
      await requireProfile();
      await service.stop(id);
      return textResult({ stopped: true });
    }
    case "veltab_delete_profile": {
      const deleteData = args["delete_data"] === undefined ? true : Boolean(args["delete_data"]);
      await requireProfile();
      await service.remove(id, { deleteData });
      return textResult({ deleted: true });
    }
    case "veltab_calibrate_profile": {
      const result = await service.calibrate(id);
      return textResult({ changed: result.changed, geo: result.geo });
    }
    case "veltab_geo": {
      if (!deps.geoDetect) {
        return textResult(
          "this edition does not support arbitrary proxy probing; use calibrate_profile",
          true,
        );
      }
      return textResult({
        geo: await deps.geoDetect(args["proxy"] !== undefined ? str("proxy") : null),
      });
    }
    case "veltab_takeover_url": {
      const record = await requireProfile();
      const mode = str("mode") === "control" ? "control" : "watch";
      return textResult({ url: await deps.takeoverUrl(record, mode) });
    }
    case "veltab_cdp_url": {
      const record = await requireProfile();
      if ((record.engine === "" ? "chromium" : record.engine) === "firefox") {
        return textResult(
          "firefox profiles expose no CDP endpoint; use veltab_playwright_url or the MCP page tools",
          true,
        );
      }
      const url = deps.cdpUrl ? await deps.cdpUrl(id) : `${deps.baseUrl}/cdp/${record.id}`;
      return textResult({ url });
    }
    case "veltab_playwright_url": {
      const record = await requireProfile();
      if ((record.engine === "" ? "chromium" : record.engine) !== "firefox") {
        return textResult(
          "This profile does not run the firefox engine, so it has no Playwright (Juggler) endpoint. Use veltab_cdp_url for its CDP endpoint instead.",
          true,
        );
      }
      if (!deps.playwrightUrl) {
        return textResult("this edition does not serve a Playwright endpoint", true);
      }
      return textResult({
        url: await deps.playwrightUrl(id),
        note: 'Patched Playwright (< 1.63) only: firefox.connect(url, { headers: { Authorization: "Bearer <API key>" } }). One client at a time; the browser must be running. Anyone with this URL and your API key fully controls this browser and can export its sign-ins — revoke the key at once if it leaks.',
      });
    }
    case "veltab_lease": {
      const action = str("action");
      if (action === "release") service.lease.release(id, holder, false);
      return textResult(service.lease.snapshot(id));
    }
    case "veltab_screenshot": {
      const bytes = await withDriver((driver) => driver.screenshot());
      return textResult({ jpeg_base64: toBase64(bytes) });
    }
    case "veltab_snapshot": {
      return withDriver(async (driver) =>
        textResult(await driver.snapshot()),
      );
    }
    case "veltab_click": {
      return withDriver(async (driver) => {
        if (args["ref"] !== undefined) {
          await driver.click({ ref: Number(args["ref"]) });
        } else if (args["selector"] !== undefined && str("selector")) {
          await driver.click({ selector: str("selector") });
        } else if (args["x"] !== undefined && args["y"] !== undefined) {
          await driver.click({ x: num("x")!, y: num("y")! });
        } else {
          throw new Error("click needs ref, selector, or x/y");
        }
        return textResult({ clicked: true });
      });
    }
    case "veltab_type": {
      return withDriver(async (driver) => {
        const submit = Boolean(args["submit"]);
        if (args["ref"] !== undefined) {
          await driver.type({ ref: Number(args["ref"]) }, str("text"), {
            submit,
          });
        } else if (args["selector"] !== undefined && str("selector")) {
          await driver.type({ selector: str("selector") }, str("text"), {
            clear:
              args["clear"] === undefined ? undefined : Boolean(args["clear"]),
            submit,
          });
        } else {
          throw new Error("type needs ref or selector");
        }
        return textResult({ typed: true });
      });
    }
    case "veltab_scroll": {
      return withDriver(async (driver) => {
        await driver.scroll(num("dy") ?? 400);
        return textResult({ scrolled: true });
      });
    }
    case "veltab_wait_for": {
      return withDriver(async (driver) => {
        await driver.waitFor({
          text: str("text"),
          selector: str("selector"),
          timeoutMs: Math.min(60_000, num("timeout_ms") ?? 10_000),
        });
        return textResult({ found: true });
      });
    }
    case "veltab_tabs": {
      return withDriver(async (driver) => {
        const action = str("action") || "list";
        if (action === "list") return textResult(await driver.listTabs());
        if (action === "new") {
          return textResult(await driver.openTab(str("url") || "about:blank"));
        }
        if (action === "close") {
          await driver.closeTab(str("tab_id"));
          return textResult({ closed: true });
        }
        if (action === "activate") {
          await driver.activateTab(str("tab_id"));
          return textResult({ activated: true });
        }
        throw new Error(`unknown tabs action ${action}`);
      });
    }
    case "veltab_downloads": {
      await requireProfile();
      const data = await connectSidecarData(deps.host.runtime, `fp-${id}`);
      return textResult({ downloads: await data.listDownloads() });
    }
    case "veltab_upload": {
      await requireProfile();
      const data = await connectSidecarData(deps.host.runtime, `fp-${id}`);
      await data.upload(str("filename"), decodeBase64(str("content_base64")));
      return textResult({ uploaded: true });
    }
    case "veltab_navigate": {
      return withDriver(async (driver) => {
        await driver.navigate(str("url"));
        return textResult({ navigated: true });
      });
    }
    case "veltab_evaluate": {
      return withDriver(async (driver) =>
        textResult({ value: await driver.evaluate(str("expression")) }),
      );
    }
    case "veltab_page_text": {
      return withDriver(async (driver) =>
        textResult({ text: await driver.pageText(num("max_chars") ?? 10_000) }),
      );
    }
    case "veltab_list_proxies": {
      if (!deps.listProxies) {
        return textResult({
          supported: false,
          note: "The proxy library is not available on this server.",
        });
      }
      return textResult(await deps.listProxies());
    }
    case "veltab_list_vault_entries": {
      if (!deps.vault) return textResult("the secure store is not available on this server", true);
      return textResult({
        entries: await deps.vault.listEntries(
          vaultCaller,
          args["q"] !== undefined ? str("q") : undefined,
        ),
      });
    }
    case "veltab_reveal_vault_entry": {
      if (!deps.vault) return textResult("the secure store is not available on this server", true);
      return textResult({ password: await deps.vault.revealPassword(vaultCaller, str("id")) });
    }
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
