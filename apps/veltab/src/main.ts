/**
 * The Veltab self-hosted server: the shared gateway + MCP mounted
 * on Node's http server, the local edition ports wired in, and the
 * stream proxies (KasmVNC takeover, CDP relay, camera, Playwright
 * relay) implemented over Node upgrades and the runtime Channel —
 * the edition code the gateway's pure rules anticipate (ADR-0030).
 *
 * Stream-proxy auth: takeover/CDP/camera accept either an
 * authenticated session/API-key identity or a signed, expiring
 * per-profile token (the same token the takeover URLs carry). The
 * Playwright relay accepts an authenticated identity only (ADR-0039).
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { Duplex } from "node:stream";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { Hono } from "hono";
import { serve as nodeServe } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { NODELINK_PROTOCOL_VERSION, type NodeLinkHelloPayload } from "@veltab/contract";
import {
  checkCoreFonts,
  checkScreenCoherence,
  checkTlsExtensions,
  checkVersionTriad,
  checkWebGlPair,
  DefaultBrowserService,
  fingerprintProbeScript,
  gpuPersonaFor,
  guestScreenSize,
  majorVersion,
  versionFromUa,
  type FingerprintProbe,
  type ProfileRecord,
  type ProfileStatus,
} from "@veltab/browser";
import {
  ApiError,
  VaultService,
  cdpContainerPath,
  createBrowserGateway,
  errorBodyOf,
  kasmControlAuth,
  kasmWatchAuth,
  listProxyResources,
  mcpRoutes,
  openUpstreamUpgrade,
  rewriteCdpTargets,
  type ProxyLibraryDeps,
} from "@veltab/gateway";
import {
  cdpClosePage,
  cdpCreatePage,
  cdpDialPage,
  type BrowserHost,
  type SocketChannel,
} from "@veltab/host";
import { createDockerHost, type DockerRuntime } from "./host/docker/docker-runtime";
import { configFromEnv, isCloudMode, validateConfig, type ServerConfig } from "./local/config";
import { JsonProfileStore } from "./local/store";
import { JsonProxyStore, ProxyUriCodec } from "./local/proxy-store";
import { JsonVaultStore } from "./local/vault-store";
import { resolveNotifyKey } from "./local/notify-key";
import { resolveVaultMasterKey } from "./local/vault-key";
import { JsonlAuditLog } from "./local/audit";
import { JsonlOperationLog } from "./local/operations";
import { fpb1BackupCodec } from "./local/backup-codec";
import { LocalAuth, randomToken } from "./local/auth";
import { ApiKeyStore } from "./local/api-keys";
import { apiKeyRoutes, apiKeyUsageMiddleware } from "./local/api-key-routes";
import { LocalEventBus } from "./local/event-bus";
import { AccountEventHub } from "./local/event-hub";
import { NotifyConfigError, NotifyWebhook, type NotifySettingsPatch } from "./local/notify";
import { LocalGeoProbe } from "./local/geo";
import {
  PlaywrightRelayRegistry,
  playwrightRefusal,
  type PlaywrightRefusal,
} from "./local/playwright-relay";
import { NodeLinkClient } from "./nodelink/client";
import { createDataPlaneHandlers, createStreamTokenVerifier } from "./nodelink/data-plane";
import { EventStore } from "./nodelink/events";
import { DataRelay } from "./nodelink/data-relay";
import { CommandExecutor } from "./nodelink/executor";
import { loadOrCreateNodeKey, loadRegistration, trustedPlatformKeys } from "./nodelink/identity";
import { archOf } from "./nodelink/register";
import { upstreamUpgradeHeaders } from "./upgrade-headers";
import { proxyTakeoverHttp } from "./takeover-http";
import { kasmSocketPath, takeoverPageUrl } from "./takeover-url";
import {
  captureProfileScreenshot,
  captureProfileThumb,
  invalidateProfileScreenshot,
  profileScreenshotVersion,
  type ProfileScreenshotDeps,
} from "./profile-screenshot";
import { dataFailureDetail } from "./selfcheck-data";

const VERSION = "2.0.0";

/**
 * Set up the profile network in the background. A Docker outage
 * at boot must not take the server down with it: the failure is
 * logged once, the HTTP surface still starts, and Docker calls
 * fail per-request until Docker is reachable (a restart retries
 * this). Letting the rejection escape would kill the process —
 * an unreachable socket made the whole server exit at startup.
 */
function ensureNetworkInBackground(runtime: DockerRuntime): void {
  void runtime.ensureNetwork().catch((error: unknown) => {
    console.error(
      "veltab: Docker profile network setup failed; browser " +
        "profiles cannot start until Docker is reachable: " +
        (error instanceof Error ? error.message : String(error)),
    );
  });
}

function main(): void {
  const config = configFromEnv();
  const cloudMode = isCloudMode(config, config.dataDir);
  const invalid = validateConfig(config);
  if (invalid) {
    console.error(`veltab: ${invalid}`);
    process.exit(2);
  }
  if (cloudMode) {
    startCloud(config);
    return;
  }

  const apiKeys = new ApiKeyStore(config.dataDir);
  const auth = new LocalAuth(config.dataDir, config.adminPassword, config.apiKey, apiKeys);
  const repo = new JsonProfileStore(config.dataDir);
  const proxyStore = new JsonProxyStore(config.dataDir);
  const proxyCodec = new ProxyUriCodec(config.dataDir);
  const audit = new JsonlAuditLog(config.dataDir, () => new Date().toISOString());
  const geo = new LocalGeoProbe(config.geoDetectUrl);
  const events = new LocalEventBus();
  // The notify sealing key lives in the data dir (notify.key),
  // decoupled from the server credentials: rotating
  // ADMIN_PASSWORD or the API key must not orphan the stored
  // webhook secret. The credential-derived key is passed as the
  // legacy key so a secret sealed under it migrates on boot.
  const legacyNotifyKey = createHash("sha256")
    .update(`${config.adminPassword}:${config.apiKey}:${config.dataDir}:notify`)
    .digest();
  const notifyKey = resolveNotifyKey({ dataDir: config.dataDir });
  if (!notifyKey) {
    console.error(
      "veltab: could not create or read notify.key in the data dir;" +
        " the webhook secret stays bound to the current server credentials",
    );
  }
  const notify = new NotifyWebhook({
    dataDir: config.dataDir,
    secretKey: notifyKey ?? legacyNotifyKey,
    legacySecretKey: legacyNotifyKey,
  });
  const host: BrowserHost & { runtime: DockerRuntime } = createDockerHost({
    socketPath: config.dockerSocket,
    network: config.dockerNetwork,
    dataDir: config.dataDir,
    memoryMb: config.containerMemoryMb,
    cpus: config.containerCpus,
    pidsLimit: config.containerPidsLimit,
    platform: config.browserPlatform || undefined,
  });
  ensureNetworkInBackground(host.runtime);
  // Browser images are mutable tags: re-pull them in the
  // background so this install picks up fixed browser builds
  // instead of staying on the digest its first pull fetched.
  // start() recreates a profile container whose image ID has
  // drifted from the tag, so a moved tag lands on the profile's
  // next start; running containers are untouched and a failed
  // pull only logs.
  void host.runtime
    .refreshImages([config.images.chromium, config.images.firefox])
    .then((results) => {
      for (const result of results) {
        if (result.error) {
          console.error(
            `veltab: browser image refresh failed (${result.image}): ${result.error}`,
          );
        } else if (result.updated) {
          console.log(`veltab: browser image updated: ${result.image}`);
        }
      }
    });

  const service = new DefaultBrowserService({
    host,
    repo,
    geo,
    audit,
    events,
    clock: {
      now: () => Date.now(),
      iso: () => new Date().toISOString(),
      randomId: () => randomToken(9),
      randomToken: (bytes: number) => randomToken(bytes),
    },
    defaultEngine: "chromium",
    defaultIdleStopMinutes: config.idleStopMinutes,
    tickIntervalMs: 60_000,
    allowPrivateProxy: config.allowPrivateProxy,
  });
  service.runTicks();

  const operations = new JsonlOperationLog(config.dataDir);

  // Secure store: shared VaultService over the local JSON store.
  // The master key is resolved once at startup (env override, or
  // the generated DATA_DIR/vault.key); null keeps every secure
  // store endpoint UNAVAILABLE rather than plaintext.
  const vaultMasterKey = resolveVaultMasterKey({
    envValue: config.vaultMasterKey,
    dataDir: config.dataDir,
  });
  const vault = new VaultService({
    store: new JsonVaultStore(config.dataDir),
    masterKey: () => vaultMasterKey,
    profileExists: async (id) => (await repo.get(id)) !== null,
    audit,
  });

  const eventHub = new AccountEventHub({
    events,
    loadProfile: async (profileId) => {
      const record = await service.get(profileId);
      if (!record) return null;
      return toResource(record, await service.status(profileId));
    },
  });
  const eventWss = new WebSocketServer({ noServer: true });

  const signer = new TokenSigner(`${config.adminPassword}:${config.apiKey}:${config.dataDir}`);
  const webDist = process.env.VELTAB_WEB_DIST ?? "";
  const { app, identify } = buildApp({
    config,
    service,
    host,
    auth,
    apiKeys,
    audit,
    operations,
    geo,
    signer,
    webDist,
    vault,
    notify,
    eventHub,
    proxyStore,
    proxyCodec,
  });

  const address = config.listenAddr.split(":").slice(0, -1).join(":") || "0.0.0.0";
  const port = Number(config.listenAddr.split(":").pop() ?? 8080);
  const hostname = address === "0.0.0.0" ? undefined : address;
  const server = nodeServe({ fetch: app.fetch, hostname, port }, (info) => {
    console.log(`veltab ${VERSION} listening on ${info?.address}:${info?.port}`);
  });
  server.on("upgrade", (request, socket, head) => {
    void routeUpgrade({
      request,
      socket: socket as import("node:net").Socket,
      head,
      service,
      runtime: host.runtime,
      auth,
      audit,
      signer,
      config,
      eventHub,
      eventWss,
    });
  });
}

// ----------------------------------------------------------------
// Cloud node mode (NodeLink v1): no console auth, gateway, or MCP;
// a minimal loopback status endpoint plus the NodeLink client.

function startCloud(config: ServerConfig): void {
  const repo = new JsonProfileStore(config.dataDir);
  const audit = new JsonlAuditLog(config.dataDir, () => new Date().toISOString());
  const geo = new LocalGeoProbe(config.geoDetectUrl);
  const host: BrowserHost & { runtime: DockerRuntime } = createDockerHost({
    socketPath: config.dockerSocket,
    network: config.dockerNetwork,
    dataDir: config.dataDir,
    memoryMb: config.containerMemoryMb,
    cpus: config.containerCpus,
    pidsLimit: config.containerPidsLimit,
    platform: config.browserPlatform || undefined,
  });
  ensureNetworkInBackground(host.runtime);

  const service = new DefaultBrowserService({
    host,
    repo,
    geo,
    audit,
    clock: {
      now: () => Date.now(),
      iso: () => new Date().toISOString(),
      randomId: () => randomToken(9),
      randomToken: (bytes: number) => randomToken(bytes),
    },
    defaultEngine: "chromium",
    defaultIdleStopMinutes: config.idleStopMinutes,
    tickIntervalMs: 60_000,
    allowPrivateProxy: config.allowPrivateProxy,
  });
  // Cloud mode never runs the idle watchdog on its own; session.tick
  // decisions are computed cloud-side.

  const identity = loadOrCreateNodeKey(config.dataDir);
  const events = new EventStore(config.dataDir);
  const auditSink = {
    record: (entry: { actor: string; action: string; detail?: string | null }) =>
      audit.record({
        actor: entry.actor,
        action: entry.action,
        detail: entry.detail ?? null,
      }),
  };

  const listenPort = Number(config.listenAddr.split(":").pop() ?? 8080);
  let client: NodeLinkClient | null = null;
  const dataRelay = new DataRelay({
    agentPort: listenPort,
    sendEvent: (type, payload) => {
      client?.emitEphemeralEvent(type, payload);
    },
  });
  const executor = new CommandExecutor({
    service,
    repo,
    host,
    audit: auditSink,
    dataRelay,
    events: {
      emit: (type, payload) => {
        client?.emitEvent(type, payload);
      },
    },
    epochs: events,
    nowIso: () => new Date().toISOString(),
    agentVersion: VERSION,
    onPlatformKeyRotation: (publicKey, keyId) => {
      client?.applyPlatformKeyRotation(publicKey, keyId);
    },
    onPlatformKeyRetirement: (keyId) => {
      client?.applyPlatformKeyRetirement(keyId);
    },
    onDrain: (reason) => {
      console.log(`veltab nodelink: draining${reason ? `: ${reason}` : ""}`);
    },
  });

  const capacityFacts = async (): Promise<{ running: number; freeSlots: number }> => {
    const instances = await host.runtime.list();
    const running = instances.filter((instance) => instance.running).length;
    return {
      running,
      freeSlots: Math.max(0, config.cloud.capacityProfiles - running),
    };
  };

  const helloFacts = async (): Promise<NodeLinkHelloPayload> => {
    const [chromiumId, firefoxId] = await Promise.all([
      host.runtime.dockerApi.imageId(config.images.chromium),
      host.runtime.dockerApi.imageId(config.images.firefox),
    ]);
    const chromiumAvailable = chromiumId !== "";
    const firefoxAvailable = firefoxId !== "";
    const capacity = await capacityFacts();
    const imagesPresent: string[] = [];
    if (chromiumAvailable) imagesPresent.push(config.images.chromium);
    if (firefoxAvailable) imagesPresent.push(config.images.firefox);
    return {
      agentVersion: VERSION,
      protocolVersion: NODELINK_PROTOCOL_VERSION,
      engines: [
        {
          id: "chromium",
          version: imageTag(config.images.chromium),
          available: chromiumAvailable,
        },
        {
          id: "firefox",
          version: imageTag(config.images.firefox),
          available: firefoxAvailable,
        },
      ],
      arch: archOf(process.arch),
      os: process.platform,
      capacity: {
        maxProfiles: config.cloud.capacityProfiles,
        running: capacity.running,
        freeSlots: capacity.freeSlots,
      },
      caps: {
        dataPersistsWhenStopped: host.runtime.caps.dataPersistsWhenStopped,
        rawTcp: host.runtime.caps.rawTcp,
      },
      imagesPresent,
    };
  };

  const runningSet = async (): Promise<{ profileId: string; since: string }[]> => {
    const instances = await host.runtime.list();
    return instances
      .filter((instance) => instance.running)
      .map((instance) => ({
        profileId:
          instance.labels["veltab.profile"] ??
          (instance.ref.startsWith("fp-") ? instance.ref.slice(3) : instance.ref),
        since: instance.startedAt ?? new Date().toISOString(),
      }));
  };

  client = new NodeLinkClient({
    config: config.cloud,
    dataDir: config.dataDir,
    agentVersion: VERSION,
    identity,
    helloFacts,
    runningSet,
    freeSlots: async () => (await capacityFacts()).freeSlots,
    executor,
    dataRelay,
    events,
    audit: auditSink,
    onStatus: (status) => {
      if (status.connected && status.nodeId) {
        console.log(`veltab nodelink: connected to cloud as ${status.nodeId}`);
      }
    },
  });

  void client.whenRegistered().then((registration) => {
    if (!registration) return;
    console.log(
      `veltab ${VERSION} cloud mode enabled: node ${registration.nodeId} (${registration.hostname})`,
    );
  });
  // Restore per-profile SNAPSHOT_TOKEN registrations from running
  // containers after an agent restart/redeploy; never block startup.
  void (async () => {
    try {
      if (typeof host.runtime.snapshotTokenOf !== "function") return;
      const instances = await host.runtime.list();
      for (const instance of instances) {
        const profileId = instance.labels["veltab.profile"];
        if (!profileId) continue;
        const token = await host.runtime.snapshotTokenOf(instance.ref);
        if (token) service.noteSnapshotToken(profileId, token);
      }
    } catch (error) {
      console.error(
        `veltab nodelink: snapshot token recovery failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  })();

  void client.start().catch((error: unknown) => {
    console.error(`veltab nodelink: ${error instanceof Error ? error.message : String(error)}`);
  });

  const streamVerifier = createStreamTokenVerifier({
    // Read cloud-node.json on each verification so platform key
    // rotations persisted by NodeLinkClient take effect immediately.
    // The rotated-out key stays in the trusted set until the cloud
    // retires it, so tokens minted just before a rotation still
    // verify during the overlap window.
    publicKeys: () => {
      const registration = loadRegistration(config.dataDir);
      if (!registration) return [];
      return trustedPlatformKeys(registration).map((key) => ({
        keyB64url: key.publicKey,
        keyId: key.keyId,
      }));
    },
  });
  const dataPlane = createDataPlaneHandlers({
    service,
    runtime: host.runtime,
    verifier: streamVerifier,
  });

  const app = new Hono();
  app.get("/v1/node/status", async (context) => {
    const capacity = await capacityFacts();
    return context.json({
      version: VERSION,
      nodeId: client?.nodeId ?? null,
      connected: client?.connected ?? false,
      capacity: {
        maxProfiles: config.cloud.capacityProfiles,
        running: capacity.running,
        freeSlots: capacity.freeSlots,
      },
    });
  });
  // WP3 data plane: the NodeLink WSS data relay targets this loopback port; the cloud relays to the same number.
  app.all("/proxy/:profileId/:port/*", dataPlane.http);
  app.all("/proxy/:profileId/:port", dataPlane.http);

  const server = nodeServe(
    { fetch: app.fetch, hostname: "127.0.0.1", port: listenPort },
    (info) => {
      console.log(`veltab ${VERSION} node status on ${info?.address}:${info?.port}`);
    },
  );
  server.on("upgrade", (request, socket, head) => {
    void dataPlane.upgrade(request as IncomingMessage, socket as import("node:net").Socket, head);
  });
}

function imageTag(image: string): string {
  const slash = image.lastIndexOf("/");
  const colon = image.lastIndexOf(":");
  return colon > slash ? image.slice(colon + 1) : "latest";
}

// ----------------------------------------------------------------
// Token signing: payload "<profileId>:<mode>:<expiresAtMs>" +
// HMAC. Takeover URLs carry it; the proxies verify it.

class TokenSigner {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = createHash("sha256").update(secret).digest();
  }

  sign(profileId: string, mode: string, ttlMs = 30 * 60_000): string {
    const payload = `${profileId}:${mode}:${Date.now() + ttlMs}`;
    const sig = createHmac("sha256", this.key).update(payload).digest("base64url");
    return `${Buffer.from(payload).toString("base64url")}.${sig}`;
  }

  /** Profile + mode when valid and unexpired; null otherwise. */
  verify(token: string, expectMode?: string): { profileId: string; mode: string } | null {
    const dot = token.indexOf(".");
    if (dot === -1) return null;
    let payload: string;
    try {
      payload = Buffer.from(token.slice(0, dot), "base64url").toString("utf8");
    } catch {
      return null;
    }
    const expected = createHmac("sha256", this.key).update(payload).digest("base64url");
    const given = token.slice(dot + 1);
    if (
      given.length !== expected.length ||
      !timingSafeEqual(Buffer.from(given), Buffer.from(expected))
    ) {
      return null;
    }
    const parts = payload.split(":");
    const [profileId, mode, expiresAt] = parts as [string, string, string];
    if (!profileId || !mode || !Number.isFinite(Number(expiresAt))) return null;
    if (Date.now() > Number(expiresAt)) return null;
    if (expectMode && mode !== expectMode) return null;
    return { profileId, mode };
  }
}

// ----------------------------------------------------------------
// The Hono app: edition endpoints + gateway + MCP + static console.

interface AppParts {
  config: ServerConfig;
  service: DefaultBrowserService;
  host: BrowserHost & { runtime: DockerRuntime };
  auth: LocalAuth;
  apiKeys: ApiKeyStore;
  audit: JsonlAuditLog;
  operations: JsonlOperationLog;
  geo: LocalGeoProbe;
  signer: TokenSigner;
  webDist: string;
  vault: VaultService;
  notify: NotifyWebhook;
  eventHub: AccountEventHub;
  proxyStore: JsonProxyStore;
  proxyCodec: ProxyUriCodec;
}

function buildApp(parts: AppParts): {
  app: Hono;
  identify: (request: Request) => Promise<{ role: string; actor: string; canOperate: boolean; viaApiKey: boolean; profileIds?: string[] }>;
} {
  const { config, service, host, auth, apiKeys, audit, operations, geo, signer, webDist, vault, notify, eventHub, proxyStore, proxyCodec } = parts;

  const app = new Hono();
  app.onError((error, context) => {
    const body = errorBody(error);
    return context.json({ error: body }, body.code as 500);
  });

  app.use("*", apiKeyUsageMiddleware(apiKeys));

  app.post("/v1/login", async (context) => {
    const body = (await context.req.raw.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
    };
    try {
      const result = auth.login(body.username ?? "", body.password ?? "");
      if (!result) throw wireError("UNAUTHENTICATED", "login failed");
      context.header(
        "set-cookie",
        `fp_session=${result.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 24 * 3600}`,
      );
      return context.json({ user: { username: body.username ?? "", role: result.role } });
    } catch (error) {
      return context.json(
        {
          error: {
            code: 401,
            message: error instanceof Error ? error.message : "login failed",
            status: "UNAUTHENTICATED",
          },
        },
        401,
      );
    }
  });

  app.post("/v1/logout", (context) => {
    context.header("set-cookie", "fp_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return context.json({});
  });

  app.get("/v1/me", (context) => {
    const identity = auth.identify(context.req.raw.headers);
    if (!identity) {
      return context.json(
        { error: { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" } },
        401,
      );
    }
    return context.json({
      user: { username: identity.username, role: identity.role },
      ...notify.view(),
    });
  });

  // Notify webhook settings (cloud /v1/me parity): the secret is
  // write-only — reads expose notifyWebhookConfigured, and the one
  // plaintext copy is the :notifySecret rotation response.
  app.patch("/v1/me", async (context) => {
    const identity = auth.identify(context.req.raw.headers);
    if (!identity) {
      return context.json(
        { error: { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" } },
        401,
      );
    }
    if (identity.role === "viewer") {
      return context.json(
        { error: { code: 403, message: "forbidden", status: "PERMISSION_DENIED" } },
        403,
      );
    }
    const body = (await context.req.raw.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: NotifySettingsPatch = {};
    if (body["notifyWebhookUrl"] !== undefined) {
      patch.notifyWebhookUrl = body["notifyWebhookUrl"] as string | null;
    }
    if (body["notifyWebhookSecret"] !== undefined) {
      patch.notifyWebhookSecret = body["notifyWebhookSecret"] as string | null;
    }
    if (body["notifyWebhookEnabled"] !== undefined) {
      patch.notifyWebhookEnabled = body["notifyWebhookEnabled"] as boolean;
    }
    if (body["notifyWebhookEvents"] !== undefined) {
      patch.notifyWebhookEvents = body["notifyWebhookEvents"] as string[] | null;
    }
    if (Object.keys(patch).length === 0) {
      const bodyError = errorBodyOf(
        new ApiError("INVALID_ARGUMENT", "Nothing to update. Send a notify webhook field."),
      );
      return context.json({ error: bodyError }, bodyError.code as 400);
    }
    try {
      const view = notify.update(patch);
      if (patch.notifyWebhookUrl !== undefined || patch.notifyWebhookSecret !== undefined) {
        void audit.record({
          actor: identity.username,
          action: "notify_webhook_config",
          detail: JSON.stringify({ configured: Boolean(view.notifyWebhookUrl) }),
        });
      }
      return context.json({
        user: { username: identity.username, role: identity.role },
        ...view,
      });
    } catch (error) {
      if (error instanceof NotifyConfigError) {
        const bodyError = errorBodyOf(new ApiError(error.status, error.message, error.reason));
        return context.json({ error: bodyError }, bodyError.code as 400);
      }
      throw error;
    }
  });

  app.post("/v1/me:notifyTest", async (context) => {
    const identity = auth.identify(context.req.raw.headers);
    if (!identity) {
      return context.json(
        { error: { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" } },
        401,
      );
    }
    if (identity.role === "viewer") {
      return context.json(
        { error: { code: 403, message: "forbidden", status: "PERMISSION_DENIED" } },
        403,
      );
    }
    try {
      const delivery = await notify.test();
      return context.json({ ok: true, delivery });
    } catch (error) {
      if (error instanceof NotifyConfigError) {
        const bodyError = errorBodyOf(new ApiError(error.status, error.message, error.reason));
        return context.json({ error: bodyError }, bodyError.code as 400);
      }
      throw error;
    }
  });

  app.post("/v1/me:notifySecret", (context) => {
    const identity = auth.identify(context.req.raw.headers);
    if (!identity) {
      return context.json(
        { error: { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" } },
        401,
      );
    }
    if (identity.role === "viewer") {
      return context.json(
        { error: { code: 403, message: "forbidden", status: "PERMISSION_DENIED" } },
        403,
      );
    }
    const { secret, view } = notify.generateSecret();
    void audit.record({
      actor: identity.username,
      action: "notify_webhook_config",
      detail: JSON.stringify({ configured: Boolean(view.notifyWebhookUrl), rotated: true }),
    });
    return context.json({ secret, ...view });
  });

  app.get("/v1/notifyDeliveries", (context) => {
    const identity = auth.identify(context.req.raw.headers);
    if (!identity) {
      return context.json(
        { error: { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" } },
        401,
      );
    }
    const pageSize = Math.max(
      1,
      Math.min(200, Number(new URL(context.req.raw.url).searchParams.get("page_size")) || 50),
    );
    return context.json({ deliveries: notify.recentDeliveries(pageSize) });
  });

  // The account event stream is a WebSocket upgrade handled in
  // routeUpgrade; a plain HTTP request gets the same 426 the
  // cloud answers.
  app.get("/v1/account/events", (context) => {
    const identity = auth.identify(context.req.raw.headers);
    if (!identity) {
      return context.json(
        { error: { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" } },
        401,
      );
    }
    return context.text("WebSocket upgrade required", 426);
  });

  const identify = async (request: Request) => {
    const identity = auth.identify(request.headers);
    if (!identity) throw new ApiError("UNAUTHENTICATED", "unauthenticated");
    return {
      role: identity.role,
      actor: identity.username,
      canOperate: identity.role !== "viewer",
      viaApiKey: identity.viaApiKey,
      ...(identity.profileIds ? { profileIds: identity.profileIds } : {}),
    };
  };

  /** The screenshot family's shared deps (profile-screenshot.ts). */
  const screenshotDeps = (): ProfileScreenshotDeps => ({
    status: (id) => service.status(id),
    connect: (ref, serviceName) => host.runtime.connect(ref, serviceName),
    snapshotTokenOf: (ref) => host.runtime.snapshotTokenOf?.(ref),
  });

  app.route(
    "/",
    apiKeyRoutes({
      store: apiKeys,
      identify,
      listProfileIds: async () => (await service.list()).map((record) => record.id),
      recordAudit: async (actor, action, metadata) => {
        await audit.record({ actor, action, detail: JSON.stringify(metadata) });
      },
    }),
  );

  const proxyLibrary: ProxyLibraryDeps = {
    store: proxyStore,
    encryptUri: (plaintext) => proxyCodec.encryptUri(plaintext),
    decryptUri: (stored) => proxyCodec.decryptUri(stored),
    detect: async (proxyUri) => geo.detect({ proxyUri, force: true }),
    assertProxyAllowed: async (proxyUri) =>
      geo.assertProxyAllowed(proxyUri, config.allowPrivateProxy),
    recordAudit: async (actor, action, detail) =>
      audit.record({ actor, action, detail: detail ?? null }),
  };

  app.route(
    "/",
    createBrowserGateway({
      service,
      identify,
      vault,
      toResource,
      takeoverUrl: async (record, _identity, mode) => {
        const token = signer.sign(record.id, mode);
        return {
          url: takeoverPageUrl(record.id, mode, token),
          wsUrl: `/${kasmSocketPath(record.id, mode, token)}`,
          mode,
          cameraPassthrough: record.cameraPassthrough,
          cameraWsUrl: record.cameraPassthrough
            ? `/camera/${record.id}?token=${signer.sign(record.id, "camera")}`
            : null,
        };
      },
      screenshot: (record) =>
        captureProfileScreenshot(screenshotDeps(), record),
      screenshotVersion: (record) =>
        profileScreenshotVersion(screenshotDeps(), record),
      screenshotThumb: (record) =>
        captureProfileThumb(screenshotDeps(), record),
      selfcheck: async (record) => selfcheck(service, host.runtime, record),
      proxyCheck: async (record) => {
        const started = Date.now();
        try {
          const detected = await geo.detect({ proxyUri: record.proxyUri, force: true });
          return { ok: true, latencyMs: Date.now() - started, geo: detected };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : "probe failed" };
        }
      },
      geoDetect: async (proxy, force) => geo.detect({ proxyUri: proxy, force }),
      proxies: proxyLibrary,
      backupCodec: fpb1BackupCodec,
      operations,
      // No metricsResources: the local server caps CPU and memory
      // per container but has no disk quota, and the metrics shape
      // is all-or-nothing — null keeps unknown values unknown.
      platformDefaultEngine: async () => "chromium",
      notify: (event, record) => {
        void notify.fire(event, { id: record.id, displayName: record.displayName });
        if (event === "profile_started") {
          // Lifecycle hook for the change-driven preview: force
          // the guest's frame version forward so open consoles
          // refetch a fresh frame instead of keeping the
          // pre-stop one. The instance may still be starting —
          // retry briefly; the sidecar's own boot-scoped version
          // covers the recreate case when this never lands.
          void (async () => {
            for (let attempt = 0; attempt < 20; attempt++) {
              if (await invalidateProfileScreenshot(screenshotDeps(), record)) {
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, 1000));
            }
          })();
        }
      },
      profileChanged: (profileId) => {
        void eventHub.publishProfileChanged(profileId);
      },
      listAudit: async (pageToken) => {
        void pageToken;
        const entries = await audit.recent(200);
        return {
          entries: entries.map((entry, index) => ({ ...entry, id: String(index) })),
        };
      },
    }),
  );

  // Playwright (Juggler) relay, plain-HTTP face: the channel itself
  // is a WebSocket upgrade handled in routeUpgrade; a non-upgrade
  // request is a client error (the cloud route's response shape),
  // not the SPA fallback.
  app.get("/playwright/:id", (context) => {
    const identity = auth.identify(context.req.raw.headers);
    if (!identity) {
      return context.json(
        { error: { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" } },
        401,
      );
    }
    return context.json(
      {
        error: {
          code: 400,
          message: "The Playwright channel requires a WebSocket upgrade.",
          status: "INVALID_ARGUMENT",
        },
      },
      400,
    );
  });

  // KasmVNC web client (the RemotePlayer iframe's document and
  // assets): the HTTP half of the takeover path, proxied to the
  // profile container's KasmVNC web root. The WebSocket half is
  // routeUpgrade; without this route the GETs fall into the SPA
  // fallback below and the player times out (see takeover-http.ts).
  app.all("/takeover/*", async (context) => {
    const response = await proxyTakeoverHttp(
      {
        verifyToken: (token, mode) => signer.verify(token, mode),
        identify: (headers) => auth.identify(headers),
        getProfile: (profileId) => service.get(profileId),
        connect: (ref) => host.runtime.connect(ref, "kasmvnc"),
      },
      context.req.raw,
    );
    return response ?? context.text("not found", 404);
  });

  app.route(
    "/",
    mcpRoutes({
      service,
      host,
      baseUrl: "http://localhost:8080",
      // Playwright (Juggler) relay for firefox profiles, served by
      // this process at /playwright/:id (see routeUpgrade, ADR-0039).
      playwrightUrl: async (id) => `ws://localhost:8080/playwright/${id}`,
      identify,
      takeoverUrl: async (record, mode) =>
        takeoverPageUrl(record.id, mode, signer.sign(record.id, mode)),
      geoDetect: async (proxy) => geo.detect({ proxyUri: proxy, force: false }),
      listProxies: () => listProxyResources({ service, identify, proxies: proxyLibrary }),
      vault: {
        listEntries: async (caller, q) =>
          (await vault.list({ q })).entries.map((entry) => ({
            id: entry.id,
            site: entry.site,
            username: entry.username,
            agentPermission: entry.agentPermission,
          })),
        revealPassword: async (caller, entryId) =>
          (await vault.reveal(caller, entryId)).password,
      },
    }),
  );

  // Static console (SPA); every other GET falls back to index.html.
  app.get("*", (context) => {
    if (!webDist || !existsSync(webDist)) {
      return context.text("console not built (set VELTAB_WEB_DIST)", 404);
    }
    const path = new URL(context.req.raw.url).pathname;
    const root = resolve(webDist);
    const file = resolve(join(root, path === "/" ? "index.html" : path.slice(1)));
    if (file.startsWith(root) && existsSync(file) && statFileSync(file).isFile()) {
      const types: Record<string, string> = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".woff2": "font/woff2",
        ".json": "application/json",
      };
      return new Response(readFileSync(file), {
        headers: { "content-type": types[extname(file)] ?? "application/octet-stream" },
      });
    }
    const index = resolve(join(root, "index.html"));
    if (existsSync(index)) {
      return new Response(readFileSync(index), { headers: { "content-type": "text/html" } });
    }
    return context.text("not found", 404);
  });

  return { app, identify };
}

// ----------------------------------------------------------------
// Stream proxies (takeover / CDP / camera / Playwright), over Node upgrades.

interface UpgradeParts {
  request: IncomingMessage;
  socket: import("node:net").Socket;
  head: Buffer;
  service: DefaultBrowserService;
  runtime: DockerRuntime;
  auth: LocalAuth;
  audit: JsonlAuditLog;
  signer: TokenSigner;
  config: ServerConfig;
  eventHub: AccountEventHub;
  eventWss: WebSocketServer;
}

async function routeUpgrade(parts: UpgradeParts): Promise<void> {
  const { request, socket } = parts;
  const url = request.url ?? "";

  // Account event stream (console sync layer): same session /
  // API-key identity as every /v1 route; no identity, no socket.
  if (new URL(url, "http://local").pathname === "/v1/account/events") {
    const identity = parts.auth.identify(new Headers(requestHeaders(request)));
    if (!identity) {
      socket.destroy();
      return;
    }
    parts.eventWss.handleUpgrade(request, socket, parts.head, (ws) => {
      parts.eventHub.attach(ws);
    });
    return;
  }

  const takeoverMatch = /^\/takeover\/([^/]+)\/(watch|control)\/([^/]+)(\/.*)$/.exec(url);
  if (takeoverMatch) {
    const [, profileId, mode, token, rest] = takeoverMatch as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    const valid = parts.signer.verify(token, mode);
    const session = parts.auth.identify(new Headers(requestHeaders(request)));
    if ((!valid || valid.profileId !== profileId) && !session) {
      socket.destroy();
      return;
    }
    const record = await parts.service.get(profileId);
    if (!record) {
      socket.destroy();
      return;
    }
    // Watch mode enforces the read-only Kasm user server-side; the
    // watch password derivation matches the entrypoint's.
    const authorization =
      mode === "watch"
        ? await kasmWatchAuth(record.kasmPassword)
        : kasmControlAuth(record.kasmPassword);
    await pipeUpgrade(request, socket, parts, profileId, "kasmvnc", rest ?? "/", {
      authorization,
    });
    return;
  }

  const cdpMatch = /^\/cdp\/([^/]+)(\/.*)$/.exec(url);
  if (cdpMatch) {
    const [, profileId, rest] = cdpMatch as unknown as [string, string, string];
    if (!(await authorizedFor(parts, profileId))) {
      socket.destroy();
      return;
    }
    await pipeUpgrade(request, socket, parts, profileId, "cdp", cdpContainerPath(rest), {});
    return;
  }

  const playwrightMatch = /^\/playwright\/([^/]+)\/?$/.exec(url);
  if (playwrightMatch) {
    const [, profileId] = playwrightMatch as unknown as [string, string];
    await playwrightUpgrade(parts, profileId);
    return;
  }

  const cameraMatch = /^\/camera\/([^/?]+)(\?token=([^&]+))?/.exec(url);
  if (cameraMatch) {
    const [, profileId, , token] = cameraMatch as unknown as [
      string,
      string,
      string | undefined,
      string,
    ];
    const valid = token ? parts.signer.verify(token, "camera") : null;
    if ((!valid || valid.profileId !== profileId) && !(await authorizedFor(parts, profileId))) {
      socket.destroy();
      return;
    }
    await pipeUpgrade(request, socket, parts, profileId, "camera", "/camera", {});
    return;
  }

  socket.destroy();
}

async function authorizedFor(parts: UpgradeParts, profileId: string): Promise<boolean> {
  const identity = parts.auth.identify(new Headers(requestHeaders(parts.request)));
  if (identity) return true;
  const token = new URL(parts.request.url ?? "", "http://local").searchParams.get("token");
  if (!token) return false;
  const valid = parts.signer.verify(token);
  return valid !== null && valid.profileId === profileId;
}

/** Live Playwright (Juggler) relays in this process (ADR-0039). */
const playwrightRelays = new PlaywrightRelayRegistry();

/** Answer a refused upgrade with a plain HTTP error, then close. */
function rejectUpgrade(
  socket: import("node:net").Socket,
  refusal: PlaywrightRefusal,
): void {
  const body = JSON.stringify({ error: refusal.message, reason: refusal.reason });
  socket.write(
    `HTTP/1.1 ${refusal.status} ${refusal.statusText}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
    () => socket.destroy(),
  );
}

/**
 * The Playwright (Juggler) relay for firefox profiles (ADR-0039):
 * the cloud gateway's pre-checks and single-connection rule (see
 * local/playwright-relay.ts), then a raw pipe to the in-container
 * bridge's Playwright server (bridgeWs, port 9334, path "/").
 * Connect and disconnect land in the audit log; the slot frees on
 * socket close, which also covers the profile stopping mid-session
 * (the runtime channel dies with the container and the pipe tears
 * down with it).
 */
async function playwrightUpgrade(parts: UpgradeParts, profileId: string): Promise<void> {
  const { request, socket } = parts;
  const identity = parts.auth.identify(new Headers(requestHeaders(request)));
  if (!identity) {
    rejectUpgrade(socket, {
      status: 401,
      statusText: "Unauthorized",
      reason: "UNAUTHENTICATED",
      message: "unauthenticated",
    });
    return;
  }
  const record = await parts.service.get(profileId);
  const status = record ? await parts.service.status(profileId) : null;
  const refusal = playwrightRefusal({
    identity,
    record,
    running: status?.running ?? false,
    controller: status?.lease.controller ?? "idle",
    alreadyConnected: playwrightRelays.has(profileId),
  });
  if (refusal) {
    rejectUpgrade(socket, refusal);
    return;
  }
  playwrightRelays.acquire(profileId);
  parts.service.leases.automationSeen(profileId);
  void parts.audit.record({
    actor: identity.username,
    action: "playwright_connect",
    detail: JSON.stringify({ profileId, userAgent: request.headers["user-agent"] ?? null }),
  });
  socket.once("close", () => {
    playwrightRelays.release(profileId);
    void parts.audit.record({
      actor: identity.username,
      action: "playwright_disconnect",
      detail: JSON.stringify({ profileId }),
    });
  });
  await pipeUpgrade(request, socket, parts, profileId, "bridgeWs", "/", {});
}

/** Pipe a Node upgrade through the runtime channel's raw socket. */
async function pipeUpgrade(
  request: IncomingMessage,
  socket: import("node:net").Socket,
  parts: UpgradeParts,
  profileId: string,
  service: "kasmvnc" | "cdp" | "camera" | "bridgeWs",
  containerPath: string,
  extraHeaders: Record<string, string>,
): Promise<void> {
  try {
    const channel = await parts.runtime.connect(`fp-${profileId}`, service);
    const headers = upstreamUpgradeHeaders(service, request.headers, extraHeaders);
    const upstream: SocketChannel = await openUpstreamUpgrade(channel, containerPath, headers);
    const web = Duplex.toWeb(socket) as import("@veltab/host").SocketChannel;
    // Head bytes Node buffered before the upgrade event.
    const parts_head = parts.head;
    if (parts_head.length) {
      const writer = upstream.writable.getWriter();
      await writer.write(parts_head);
      writer.releaseLock();
    }
    void Promise.all([
      upstream.readable.pipeTo(web.writable).catch(() => socket.destroy()),
      web.readable.pipeTo(upstream.writable).catch(() => socket.destroy()),
    ]);
  } catch {
    socket.destroy();
  }
}

function requestHeaders(request: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

// ----------------------------------------------------------------
// Wire mapping + checks.

function toResource(record: ProfileRecord, status?: ProfileStatus) {
  const engine = (record.engine === "" ? "chromium" : record.engine) as "chromium" | "firefox";
  return {
    id: record.id,
    displayName: record.displayName,
    fingerprintSeed: record.seed,
    timezone: record.timezone,
    language: record.language,
    proxyUri: record.proxyUri ? maskProxy(record.proxyUri) : null,
    proxyId: record.proxyId ?? null,
    proxyHost: record.proxyUri ? new URL(record.proxyUri).host : null,
    tags: record.tags,
    startUrl: record.startUrl,
    platform: record.platform,
    screenSize: record.screenOverride ?? undefined,
    cameraPassthrough: record.cameraPassthrough,
    idleStopMinutes: record.idleStopMinutes,
    autoSnapshotHours: record.autoSnapshotHours ?? null,
    engine,
    pinned: record.pinned,
    state: status?.state ?? ("stopped" as const),
    controller: (status?.lease.controller ?? "idle") as "idle" | "automation" | "human" | "unknown",
    lease: status
      ? {
          holderType:
            status.lease.controller === "human" ? ("human" as const) : ("automation" as const),
          holder: status.lease.holder ?? null,
          expiresAt: status.lease.expiresAt ? new Date(status.lease.expiresAt).toISOString() : null,
        }
      : null,
    chromeVersion: status?.chromeVersion ?? null,
    cdpReady: status?.ready,
    createTime: record.createdAt,
    startedAt: status?.startedAt ?? null,
  };
}

function maskProxy(proxyUri: string): string {
  const schemeEnd = proxyUri.indexOf("://");
  const at = proxyUri.lastIndexOf("@");
  if (schemeEnd > 0 && at > schemeEnd + 1) {
    return `${proxyUri.slice(0, schemeEnd + 3)}***@${proxyUri.slice(at + 1)}`;
  }
  return proxyUri;
}

async function selfcheck(
  service: DefaultBrowserService,
  runtime: DockerRuntime,
  record: ProfileRecord,
): Promise<{ name: string; status: string; detail: string }[]> {
  const checks: { name: string; status: string; detail: string }[] = [];
  const status = await service.status(record.id);
  checks.push(
    status.running
      ? { name: "instance", status: "pass", detail: "running" }
      : { name: "instance", status: "fail", detail: "not running" },
  );
  if (status.running) {
    checks.push(
      status.ready
        ? {
            name: "control",
            status: "pass",
            detail: status.chromeVersion ?? "ready",
          }
        : { name: "control", status: "fail", detail: "browser not ready" },
    );
    // Sidecar data plane: disk usage through ProfileData.
    try {
      const data = await host_data(runtime, record);
      const disk = await data.diskUsage();
      checks.push({
        name: "data",
        status: "pass",
        detail: `${disk.totalMb} MB`,
      });
    } catch (error) {
      checks.push({
        name: "data",
        status: "fail",
        detail: dataFailureDetail(error),
      });
    }
    // Fingerprint assertions (chromium only; the firefox channel
    // has no CDP page to probe).
    const engine = record.engine === "" ? "chromium" : record.engine;
    if (status.ready && engine === "chromium") {
      checks.push(
        ...(await fingerprintChecks(service, runtime, record, status)),
      );
    }
  }
  return checks;
}

type SelfcheckItems = { name: string; status: string; detail: string }[];

const sleep = (ms: number) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

/**
 * The fingerprint selfcheck items for a running chromium profile:
 * the TLS extension diff (sidecar ClientHello capture), then the
 * version triad, core-font floor and WebGL pair from one page
 * probe on a throwaway tab. Probe mechanics failing degrades the
 * affected items to warn — a probe that never ran must not read
 * as a fingerprint failure (or as a pass).
 */
async function fingerprintChecks(
  service: DefaultBrowserService,
  runtime: DockerRuntime,
  record: ProfileRecord,
  status: ProfileStatus,
): Promise<SelfcheckItems> {
  const checks: SelfcheckItems = [];
  const ref = `fp-${record.id}`;
  const platform = record.platform === "" ? "windows" : record.platform;
  const binary = versionFromUa(status.chromeVersion ?? "");
  let channel: Awaited<ReturnType<DockerRuntime["connect"]>> | undefined;
  let session: Awaited<ReturnType<typeof cdpDialPage>> | undefined;
  let pageId: string | undefined;
  try {
    channel = await runtime.connect(ref, "cdp");
    const page = await cdpCreatePage(channel, "about:blank");
    pageId = page.id;
    session = await cdpDialPage(channel, page.id);

    try {
      const extensions = await captureTlsExtensions(
        runtime,
        ref,
        service.snapshotTokenFor(record.id),
        session,
      );
      const result = checkTlsExtensions(extensions, majorVersion(binary));
      checks.push({ name: "tls-extensions", ...result });
    } catch (error) {
      checks.push({
        name: "tls-extensions",
        status: "warn",
        detail: `ClientHello capture failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    // Probe on the profile's start page when one is configured.
    // With no start URL the probe page stays on about:blank: a
    // selfcheck must never navigate the browser somewhere the
    // user did not choose.
    if (
      record.startUrl &&
      (record.startUrl.startsWith("http://") ||
        record.startUrl.startsWith("https://"))
    ) {
      await session
        .call("Page.navigate", { url: record.startUrl })
        .catch(() => undefined);
    }
    let probe: FingerprintProbe | null = null;
    for (let attempt = 0; attempt < 25 && !probe; attempt++) {
      await sleep(400);
      const value = await session
        .evaluate(fingerprintProbeScript())
        .catch(() => null);
      const candidate = value as FingerprintProbe | null;
      if (candidate && candidate.userAgent) probe = candidate;
    }
    if (!probe) {
      for (const name of ["version", "fonts", "webgl", "screen"]) {
        checks.push({
          name,
          status: "warn",
          detail: "probe page unavailable",
        });
      }
      return checks;
    }
    checks.push({
      name: "version",
      ...checkVersionTriad({
        binary,
        uaChFullVersion: probe.uaChFullVersion,
        uaVersion: versionFromUa(probe.userAgent),
      }),
    });
    checks.push({
      name: "fonts",
      ...checkCoreFonts(platform, probe.fonts),
    });
    checks.push({
      name: "webgl",
      ...checkWebGlPair(
        probe.webgl,
        gpuPersonaFor(record.seed, platform),
      ),
    });
    checks.push({
      name: "screen",
      ...checkScreenCoherence(probe.screen, guestScreenSize(record)),
    });
  } catch (error) {
    checks.push({
      name: "fingerprint",
      status: "warn",
      detail: `probe unavailable: ${error instanceof Error ? error.message : String(error)}`,
    });
  } finally {
    session?.close();
    if (channel && pageId) {
      await cdpClosePage(channel, pageId).catch(() => undefined);
    }
  }
  return checks;
}

/**
 * Capture the browser's ClientHello extension list: arm the
 * sidecar's one-shot loopback TLS listener, navigate the probe
 * tab at it (the handshake dies after the ClientHello, which is
 * all the capture needs), and poll for the recorded list.
 */
async function captureTlsExtensions(
  runtime: DockerRuntime,
  ref: string,
  token: string | undefined,
  session: Awaited<ReturnType<typeof cdpDialPage>>,
): Promise<number[]> {
  const channel = await runtime.connect(ref, "sidecar");
  const headers = token ? { "x-snapshot-token": token } : undefined;
  const arm = await channel.fetch(
    new Request("http://sidecar/tls-probe", { method: "POST", headers }),
  );
  if (!arm.ok) throw new Error(`sidecar tls-probe: HTTP ${arm.status}`);
  const { port } = (await arm.json()) as { port: number };
  await session
    .call("Page.navigate", { url: `https://127.0.0.1:${port}/` })
    .catch(() => undefined);
  for (let attempt = 0; attempt < 25; attempt++) {
    const response = await channel.fetch(
      new Request("http://sidecar/tls-probe/result", { headers }),
    );
    const body = (await response.json()) as {
      state: string;
      extensions?: number[];
    };
    if (body.state === "captured") return body.extensions ?? [];
    if (body.state === "timeout") break;
    await sleep(200);
  }
  throw new Error("no ClientHello captured");
}

async function host_data(runtime: DockerRuntime, record: ProfileRecord) {
  const { connectSidecarData } = await import("@veltab/host");
  return connectSidecarData(runtime, `fp-${record.id}`);
}

function wireError(status: string, message: string): Error & { wireStatus: string } {
  return Object.assign(new Error(message), { wireStatus: status });
}

function errorBody(error: unknown): {
  code: number;
  message: string;
  status: string;
} {
  const wireStatus = (error as { wireStatus?: string }).wireStatus;
  if (wireStatus === "UNAUTHENTICATED") {
    return { code: 401, message: "unauthenticated", status: "UNAUTHENTICATED" };
  }
  if (wireStatus === "PERMISSION_DENIED") {
    return { code: 403, message: "forbidden", status: "PERMISSION_DENIED" };
  }
  return {
    code: 500,
    message: error instanceof Error ? error.message : "internal error",
    status: "INTERNAL",
  };
}

function statFileSync(path: string): { isFile(): boolean } {
  return statSync(path);
}

main();
