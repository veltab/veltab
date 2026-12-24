/**
 * The guest contract: everything the control planes and the browser
 * image agree on. The image entrypoint consumes the environment
 * variables and serves the ports below; both editions deliver the
 * same variables and reach the same ports through their Runtime
 * adapter (`@veltab/host`). One image line, one contract.
 */

import type { EngineId } from "./engines";

/** TCP services exposed inside the browser instance. */
export const PORTS = {
  /** CDP endpoint (chromium engine; served by the in-image relay). */
  cdp: 9222,
  /** KasmVNC web client + WebSocket (human watch/takeover). */
  kasmvnc: 6901,
  /** Camera-passthrough ingest (binary JPEG frames over WebSocket). */
  camera: 6902,
  /** Profile-data sidecar (snapshot/restore/extensions/disk/logs). */
  sidecar: 9777,
  /** Firefox automation bridge HTTP API. */
  bridgeHttp: 9333,
  /** Firefox automation bridge WebSocket. */
  bridgeWs: 9334,
} as const;

/** Names a Runtime adapter can connect to inside an instance. */
export type ServiceName = keyof typeof PORTS;

/** Environment variables the entrypoint consumes. */
export const GUEST_ENV = {
  /** Fingerprint seed: integer in [seedMin, seedMax]. */
  seed: "FINGERPRINT_SEED",
  /** Engine id: chromium | firefox. */
  engine: "BROWSER_ENGINE",
  /** IANA timezone shown to sites. */
  timezone: "TIMEZONE",
  /** Locale shown to sites (BCP 47). */
  language: "LANG_CODE",
  /** Screen size as WxHx24. */
  screen: "SCREEN",
  /** Fingerprint platform: windows | macos | linux. */
  platform: "FINGERPRINT_PLATFORM",
  /**
   * Per-profile KasmVNC secret: the entrypoint configures the
   * container's Kasm users (control + derived read-only) from it,
   * and the gateway's takeover proxy authenticates with the same
   * derivation. Server-side secret; never in the wire resource.
   */
  kasmPassword: "VNC_PASSWORD",
  /** Upstream proxy URI (gost forwards a local unauthenticated port). */
  proxyServer: "PROXY_SERVER",
  /** URL opened after launch. */
  startUrl: "START_URL",
  /** Server-side KasmVNC quality cap: smooth | clear. */
  qualityTier: "QUALITY_TIER",
  /** "1" launches the fake-camera device + ingest endpoint. */
  cameraPassthrough: "CAMERA_PASSTHROUGH",
  /** GPU persona strings (chromium engine). */
  gpuVendor: "GPU_VENDOR",
  gpuRenderer: "GPU_RENDERER",
  /**
   * GPU persona capability caps as a JSON object (GpuCaps shape):
   * the entrypoint replays them into the page's WebGL getParameter
   * surface so the reported capability ceiling matches the named
   * GPU persona instead of the software renderer's limits.
   */
  gpuCaps: "GPU_CAPS",
  /**
   * "1" holds browser launch until the sidecar restore completes
   * (ephemeral-disk runtimes restore /data before Chromium starts).
   */
  restoreHold: "RESTORE_HOLD",
  /** Per-start token the sidecar requires on every non-health route. */
  snapshotToken: "SNAPSHOT_TOKEN",
} as const;

/** Quality tiers for the KasmVNC server-side cap. */
export type QualityTier = "smooth" | "clear";

/**
 * WebGL capability ceiling of one GPU persona: the values the
 * named hardware reports for the main capability queries. Pinned
 * alongside the vendor/renderer strings (never derived from the
 * host renderer) so the pair a site can read — strings and caps —
 * describes one consistent GPU.
 */
export interface GpuCaps {
  maxTextureSize: number;
  maxCubeMapTextureSize: number;
  maxRenderbufferSize: number;
  maxViewportWidth: number;
  maxViewportHeight: number;
  maxVertexAttribs: number;
  maxFragmentUniformVectors: number;
  maxVertexUniformVectors: number;
  maxVaryingVectors: number;
  maxCombinedTextureImageUnits: number;
  maxTextureImageUnits: number;
  maxVertexTextureImageUnits: number;
  /** EXT_texture_filter_anisotropic ceiling. */
  maxAnisotropy: number;
}

/**
 * The profile-data sidecar HTTP API (served on PORTS.sidecar,
 * bearer-checked by SNAPSHOT_TOKEN except /health):
 *
 *   GET    /health            readiness (no auth)
 *   GET    /snapshot          tar.gz of /data (caches/locks excluded)
 *   POST   /restore           body tar.gz; ?hold=1 extracts without
 *                             releasing the entrypoint hold
 *   POST   /skip              no snapshot exists; release the hold
 *   GET    /downloads         [{filename, size}]
 *   GET    /download?name=    one download, JSON base64
 *   POST   /upload?name=      raw body -> /data/uploads/<name>
 *   POST   /extension?name=   zip body -> /data/extensions/<name>
 *   DELETE /extension?name=   remove an installed extension
 *   GET    /disk              {totalMb, cacheMb}
 *   POST   /clean-cache       {ok, freedBytes}
 *   GET    /logs              tail of browser/sidecar logs
 *   POST   /tls-probe         arm a one-shot loopback TLS listener
 *                             that records the browser's ClientHello
 *                             extension list; returns {port}
 *   GET    /tls-probe/result  {state: "pending" | "captured" |
 *                             "timeout", extensions?: number[]}
 *   GET    /screenshot        JPEG of the X desktop root window —
 *                             the frame the takeover player streams;
 *                             ?thumb=1 serves the same frame
 *                             downscaled to 960px wide for previews
 *   GET    /screenshot/version
 *                             {version, width, height} — the frame
 *                             version (<boot>.<counter>) of the
 *                             change-driven preview: the sidecar
 *                             probes the display every ~2s and the
 *                             counter increments only when the
 *                             frame actually changed (plus on
 *                             display return and invalidate), so
 *                             clients poll this tiny JSON and
 *                             download a frame only on a new version
 *   POST   /screenshot/invalidate
 *                             force the frame version to advance
 *                             (lifecycle transitions); returns
 *                             {version}
 */
export const SIDECAR_ROUTES = [
  "/health",
  "/snapshot",
  "/restore",
  "/skip",
  "/downloads",
  "/download",
  "/upload",
  "/extension",
  "/disk",
  "/clean-cache",
  "/logs",
  "/tls-probe",
  "/tls-probe/result",
  "/screenshot",
  "/screenshot/version",
  "/screenshot/invalidate",
] as const;

/** Hostile-input bounds the sidecar enforces (mirror of its code). */
export const SIDECAR_LIMITS = {
  maxExtensionFileBytes: 16 << 20,
  maxExtensionTotalBytes: 64 << 20,
  maxDownloadBytes: 10 << 20,
  extensionName: /^[a-zA-Z0-9_-]{1,64}$/,
} as const;

/** Standard instance resource shape for runtimes that size instances. */
export interface InstanceResources {
  vcpu: number;
  memoryMib: number;
  diskMb: number;
}

/** Environment for one browser instance, fully derived. */
export interface GuestSpec {
  seed: number;
  engine: EngineId;
  timezone: string;
  language: string;
  /** "WxHx24". */
  screen: string;
  /** windows | macos | linux. */
  platform: string;
  /** KasmVNC control secret (server-generated per profile). */
  kasmPassword?: string;
  proxyUri?: string | null;
  startUrl?: string | null;
  qualityTier?: QualityTier | null;
  cameraPassthrough?: boolean;
  /** GPU persona (chromium engine only). */
  gpu?: { vendor: string; renderer: string; caps?: GpuCaps } | null;
  /** Per-start sidecar token; runtimes without a sidecar omit it. */
  snapshotToken?: string;
}

/** Flatten a GuestSpec into the GUEST_ENV variable list. */
export function guestEnv(spec: GuestSpec): Record<string, string> {
  const env: Record<string, string> = {
    [GUEST_ENV.seed]: String(spec.seed),
    [GUEST_ENV.engine]: spec.engine,
    [GUEST_ENV.timezone]: spec.timezone,
    [GUEST_ENV.language]: spec.language,
    [GUEST_ENV.screen]: spec.screen,
    [GUEST_ENV.platform]: spec.platform,
  };
  if (spec.kasmPassword) env[GUEST_ENV.kasmPassword] = spec.kasmPassword;
  if (spec.qualityTier) env[GUEST_ENV.qualityTier] = spec.qualityTier;
  if (spec.cameraPassthrough) env[GUEST_ENV.cameraPassthrough] = "1";
  if (spec.proxyUri) env[GUEST_ENV.proxyServer] = spec.proxyUri;
  if (spec.startUrl) env[GUEST_ENV.startUrl] = spec.startUrl;
  if (spec.gpu) {
    env[GUEST_ENV.gpuVendor] = spec.gpu.vendor;
    env[GUEST_ENV.gpuRenderer] = spec.gpu.renderer;
    if (spec.gpu.caps) env[GUEST_ENV.gpuCaps] = JSON.stringify(spec.gpu.caps);
  }
  if (spec.snapshotToken) env[GUEST_ENV.snapshotToken] = spec.snapshotToken;
  return env;
}
