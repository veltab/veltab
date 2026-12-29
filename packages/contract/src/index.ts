/**
 * The Veltab wire contract, shared by both editions: the profile
 * resource shape, the engine catalog, the guest (image) contract,
 * the MCP tool surface, the feature matrix, client stream-event
 * reports, and conformance cases.
 *
 * This file IS the source (no codegen). Both editions serve `/v1`
 * with the shapes below and no other aliases; the cloud is a
 * superset of the open-source surface. CI (packages/contract/
 * scripts/check.ts) verifies the feature matrix, the MCP surface,
 * and i18n parity in each edition.
 */

export {
  parseStreamEventBody,
  sanitizeStreamEventDetail,
  STREAM_EVENT_KINDS,
} from "./stream-events";
export type {
  StreamEventInput,
  StreamEventKind,
  StreamEventStatus,
} from "./stream-events";
export { DEFAULT_ENGINE, ENGINES, engineById, enginesWith, isEngineId } from "./engines";
export type { EngineCapabilities, EngineDefinition, EngineId } from "./engines";
export { guestEnv, GUEST_ENV, PORTS, SIDECAR_LIMITS, SIDECAR_ROUTES } from "./guest";
export type { GpuCaps, GuestSpec, InstanceResources, QualityTier, ServiceName } from "./guest";
export {
  canonicalJson,
  isNodeLinkCommandType,
  isNodeLinkEventType,
  isNodeLinkStreamType,
  NODELINK_COMMAND_TYPES,
  NODELINK_ERROR_REASONS,
  NODELINK_EVENT_TYPES,
  NODELINK_LIMITS,
  NODELINK_MIN_PROTOCOL_VERSION,
  NODELINK_PROTOCOL_VERSION,
  NODELINK_SIGNING_DOMAIN,
  NODELINK_STREAM_TYPES,
  nodeLinkPayloadHash,
  nodeLinkSigningInput,
  sha256Hex,
} from "./node-link";
export type {
  NodeLinkAckResult,
  NodeLinkArch,
  NodeLinkAuditEntry,
  NodeLinkCapabilitiesPayload,
  NodeLinkCapacity,
  NodeLinkCaps,
  NodeLinkCommandPayloads,
  NodeLinkCommandResults,
  NodeLinkCommandType,
  NodeLinkEngineInfo,
  NodeLinkErrorReason,
  NodeLinkEventFrame,
  NodeLinkEventPayloads,
  NodeLinkEventType,
  NodeLinkEventsAckPayload,
  NodeLinkFrame,
  NodeLinkFrameError,
  NodeLinkHeartbeatPayload,
  NodeLinkHelloPayload,
  NodeLinkHelloResult,
  NodeLinkInstance,
  NodeLinkInstanceSpec,
  NodeLinkOwnershipAssignment,
  NodeLinkPresignedTransfer,
  NodeLinkProfilePatch,
  NodeLinkProfileRecord,
  NodeLinkProfileState,
  NodeLinkRequestFrame,
  NodeLinkResources,
  NodeLinkResponseFrame,
  NodeLinkResult,
  NodeLinkStreamPayloads,
  NodeLinkStreamType,
  NodeLinkTickDecision,
  RegisterNodeRequest,
  RegisterNodeResponse,
} from "./node-link";

import type { EngineId } from "./engines";

/** Contract version; bump on breaking changes. */
export const CONTRACT_VERSION = 2;

export const DEFAULTS = {
  idleStopMinutes: 30,
  leaseMinutes: 10,
  /**
   * How long a profile may sit in `starting` before the start is
   * considered wedged (the start handler died between the state
   * claim and its write-back); the reconciliation pass promotes
   * or resets it after this bound.
   */
  startingStaleMs: 300000,
  maxSnapshotsPerProfile: 10,
  mcpMaxBodyBytes: 33554432,
  screenshotQuality: 55,
  seedMax: 2147483647,
  seedMin: 1,
  takeoverDefaultMode: "watch",
  waitForMaxTimeoutMs: 60000,
} as const;

export const SEMANTICS = {
  createStart:
    "Creating a profile does not start it unless start=true (REST /v1 and MCP in both editions).",
  errorShape:
    "Errors use the AIP-193 google.rpc.Status JSON shape: {error:{code,message,status,details?}} where code is the HTTP status and status is the canonical google.rpc code name. Machine-readable reasons ride in details[0] as google.rpc.ErrorInfo.",
  lease:
    "Watch mode is a view-only stream that never disturbs automation. Control mode holds a human lease for leaseMinutes (heartbeat extends it); while a human lease is held, automation page operations and CDP are refused and the error names the lease holder class, never a private holder id in Cloud responses. Releasing requires the holder or an explicit force flag from an authorized caller.",
  profileName:
    "Profile names are unique per account (Cloud) / per instance (open source). Creating, renaming, or cloning to an existing name fails with 409 ALREADY_EXISTS and reason PROFILE_NAME_EXISTS.",
  seed: "Fingerprint seeds are integers in [seedMin, seedMax]. An absent seed on create means 'assign a random seed in range'; an explicit seed outside the range (including 0) is INVALID_ARGUMENT on create, update, clone, and MCP.",
  snapshots:
    "A profile keeps at most maxSnapshotsPerProfile snapshots. Creating a snapshot beyond the cap prunes the oldest one(s); every prune is written to the audit log.",
  takeover:
    "A takeover URL defaults to mode=watch (view-only). mode=control acquires the human lease. Tokens are short-lived (leaseMinutes) and scoped to one profile and mode. The takeover-url response also carries wsUrl: an absolute ws/wss URL pointing straight at the KasmVNC websocket endpoint (same mode and token); the shared console player frames the KasmVNC client page (url) inside its own shell instead of embedding a third-party page. Watch is enforced server-side by the read-only Kasm user the gateway proxies to, and the response carries qualityTier (the server-side KasmVNC quality cap in force) plus clearQualityEntitled so the player can lock its clear option when the tier does not include it. A lease action of 'watch' is a presence heartbeat: it registers or refreshes the caller as a watcher (driving the viewer count) without touching the control lease, and read-only identities may send it.",
  engine:
    "A profile's engine is fixed at creation (chromium | firefox; the public engine names — upstream project names never appear in the API). Changing engine on an existing profile is not supported (recreate the profile); the stored value never changes when the platform default changes. This edition's default is chromium.",
  proxy:
    "A profile binds at most one proxy URI (scheme://user:pass@host:port). Supported schemes live in the @veltab/browser protocol registry. The URI is masked on every read; credentials never leave the server, and a masked value sent back is INVALID_ARGUMENT.",
} as const;

/** AIP-193 google.rpc status name -> HTTP code. */
export const ERROR_STATUS_HTTP = {
  ABORTED: 409,
  ALREADY_EXISTS: 409,
  FAILED_PRECONDITION: 412,
  INTERNAL: 500,
  INVALID_ARGUMENT: 400,
  NOT_FOUND: 404,
  PERMISSION_DENIED: 403,
  RESOURCE_EXHAUSTED: 429,
  UNAUTHENTICATED: 401,
  UNAVAILABLE: 503,
} as const;

export type ErrorStatus = keyof typeof ERROR_STATUS_HTTP;

/** AIP-193 error body: { error: { code, message, status, details? } }. */
export interface ApiErrorBody {
  error: {
    code: number;
    message: string;
    status: ErrorStatus;
    details?: {
      "@type": "type.googleapis.com/google.rpc.ErrorInfo";
      reason: string;
      domain: string;
      metadata: Record<string, string>;
    }[];
  };
}

/** Live lifecycle state of a profile. */
export type ProfileState = "stopped" | "starting" | "running" | "stopping" | "failed";

/** Who currently drives the browser, if anyone. */
export type ProfileController = "idle" | "automation" | "human" | "unknown";

/**
 * Placement regions a cloud profile can request at creation
 * (the Cloudflare Durable Object location hints). The value
 * biases where the profile's container is placed — the platform
 * weighs it against request routing, capacity, and image
 * availability, so it is a strong preference, never a guarantee.
 * Chosen at creation and fixed for the profile's life: placement
 * cannot move afterwards, and there is no update field for it.
 */
export const PLACEMENT_REGIONS = [
  "enam",
  "wnam",
  "weur",
  "eeur",
  "apac",
  "apac-ne",
  "apac-se",
  "oc",
  "sam",
  "me",
] as const;

export type PlacementRegion = (typeof PLACEMENT_REGIONS)[number];

/**
 * Lease state as the wire carries it: the holder is never a
 * private id — holderType plus (optionally) a display label, and
 * heldBySelf tells the current caller whether they hold it.
 */
export interface ProfileLease {
  holderType: "human" | "automation" | "unknown";
  /** Display label for the holder, when the edition exposes one. */
  holder?: string | null;
  /** True when the holder is the current caller themself. */
  heldBySelf?: boolean;
  expiresAt?: string | null;
}

/** Automation endpoints for a running profile (paths, same origin). */
export interface ProfileConnection {
  cdpPath?: string | null;
  playwrightPath?: string | null;
  mcpPath?: string | null;
}

/**
 * The canonical profile resource: the one wire shape both editions
 * serve on /v1. Cloud adds resident/pinned; open source leaves
 * them unset (the console gates on adapter capabilities).
 */
export interface ProfileResource {
  id: string;
  /** Unique per account (Cloud) / per instance (open source). */
  displayName: string;
  /** Integer in [seedMin, seedMax]. */
  fingerprintSeed: number;
  timezone: string;
  /** BCP 47 locale shown to sites. */
  language: string;
  /**
   * True while the timezone follows the instance's own egress
   * ("auto"): the stored value is the last calibrated one (or the
   * neutral placeholder before the first start), and every start
   * re-derives it from the exit IP. Absent on servers that do not
   * track the auto lifecycle.
   */
  timezoneAuto?: boolean;
  /** Same lifecycle as timezoneAuto, for the language. */
  languageAuto?: boolean;
  /** Masked proxy URI (scheme://***@host); never send it back. */
  proxyUri?: string | null;
  /** Bound proxy-library entry id (proxies/<id>); null when direct fill-in or none. */
  proxyId?: string | null;
  /** host:port without credentials; absent when direct. */
  proxyHost?: string | null;
  /** Exit region when known. */
  region?: string | null;
  /** Full browser version when known (running probe or image pin). */
  chromeVersion?: string | null;
  /**
   * Fingerprint platform, fixed to "windows" at creation
   * (ADR-0048); the stored value is served as recorded. Rows
   * created before ADR-0048 may carry "macos" / "linux".
   */
  platform: string;
  /** "1920x1080" display form of the launch screen. */
  screenSize?: string | null;
  tags: string[];
  startUrl?: string | null;
  /** Minutes of idle before auto-stop; 0 disables (null = default). */
  idleStopMinutes?: number | null;
  /** Cloud only: hours between scheduled snapshots (null = off). */
  autoSnapshotHours?: number | null;
  /** Launch-time setting (default false); FAILED_PRECONDITION to change while running. */
  cameraPassthrough: boolean;
  /** Engine pinned at creation (chromium | firefox). */
  engine: EngineId;
  /** Cloud only (resident slots); open source leaves it unset. */
  resident?: boolean;
  /** Cloud only (user pin marker); open source leaves it unset. */
  pinned?: boolean;
  /**
   * Cloud only: placement region chosen at creation (see
   * PLACEMENT_REGIONS); null/absent = automatic placement.
   * Open source leaves it unset.
   */
  placementRegion?: PlacementRegion | null;
  state: ProfileState;
  /**
   * Why the profile last stopped, when the edition records one.
   * Quota stops use "active_hours_limit" / "overage_cap" (Cloud);
   * any other value is edition-specific and read as opaque.
   * Absent/null when the stop was manual or unrecorded.
   */
  stopReason?: string | null;
  /**
   * The most recent start failure, when the edition records one
   * (Cloud records it from the runtime's segment timings): which
   * stage failed and the recorded error, so a failed profile can
   * say why instead of a bare "Start failed". Absent/null when
   * no start failure is recorded.
   */
  startFailure?: {
    stage: string;
    message: string;
    /** RFC 3339 time the failure was recorded; null if unknown. */
    at: string | null;
  } | null;
  /**
   * Cloud only: live progress of an in-flight start, present
   * only while state is "starting" (absent/null otherwise and
   * on editions that do not track it). `dispatchedAt` is when
   * the start was dispatched — the moment the wait began;
   * `stage` is the pipeline stage the runtime currently
   * reports (null until it reports one); `path` is whether the
   * start restores a golden snapshot or boots the image;
   * `estimate` is the usual duration range in seconds, built
   * from recent real starts of the same engine and path — an
   * estimate, never a promise.
   */
  startProgress?: {
    dispatchedAt: string | null;
    stage: "sidecar" | "restore" | "extensions" | "browser" | null;
    stageAt: string | null;
    path: "snapshot" | "image" | null;
    estimate: { lowSeconds: number; highSeconds: number };
  } | null;
  controller: ProfileController;
  lease?: ProfileLease | null;
  /** Present while running. */
  connection?: ProfileConnection | null;
  /** Watchers on the live stream, when the edition exposes it. */
  viewerCount?: number | null;
  /** Control channel actually reachable (list signal, open source). */
  cdpReady?: boolean;
  /** RFC 3339 creation time. */
  createTime: string;
  /** RFC 3339 last update time. */
  updateTime?: string | null;
  /** Start time of the current running session, when running. */
  startedAt?: string | null;
}

/** POST /v1/profiles request. */
export interface CreateProfileRequest {
  displayName: string;
  /** "auto" detects from the exit IP (through the proxy when set). */
  timezone: string;
  language: string;
  proxyUri?: string;
  /** Bind a proxy-library entry at creation; the server resolves its URI. */
  proxyId?: string;
  tags?: string[];
  startUrl?: string;
  screen?: string;
  engine?: EngineId;
  /**
   * Cloud only: placement region for the new profile (see
   * PLACEMENT_REGIONS); absent/null = automatic placement.
   * Applies to cloud placement only.
   */
  placementRegion?: PlacementRegion | null;
  cameraPassthrough?: boolean;
  /** Scheduled snapshots (cloud). */
  autoSnapshotHours?: number | null;
  /** Start on create (REST /v1 and MCP; default false). */
  start?: boolean;
}

/** PATCH /v1/profiles/{id} request; all fields optional, three-state proxy. */
export interface UpdateProfileRequest {
  displayName?: string;
  timezone?: string;
  language?: string;
  proxyUri?: string | null;
  /** Bind (id) or unbind (null) a proxy-library entry; wins over proxyUri when both are sent. */
  proxyId?: string | null;
  tags?: string[];
  startUrl?: string | null;
  screen?: string;
  idleStopMinutes?: number | null;
  autoSnapshotHours?: number | null;
  cameraPassthrough?: boolean;
  resident?: boolean;
  pinned?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; items?: { type: string } }>;
    required?: string[];
  };
}

/** The MCP tools, identical in both editions (tools/list). */
export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "veltab_list_profiles",
    description: "List profiles with status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "veltab_create_profile",
    description:
      "Create a profile (not started unless start=true, matching REST). timezone/language 'auto' detects from exit IP (through proxy if set). seed must be in [1, 2^31). engine 'chromium' (the default) or 'firefox' pins the fingerprint engine at creation.",
    inputSchema: {
      type: "object",
      properties: {
        engine: { type: "string" },
        language: { type: "string" },
        name: { type: "string" },
        proxy: { type: "string" },
        seed: { type: "integer" },
        start: { type: "boolean" },
        startUrl: { type: "string" },
        tags: { type: "string", items: { type: "string" } },
        timezone: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "veltab_start_profile",
    description: "Start a profile. Optional startUrl is saved and opened.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        startUrl: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_stop_profile",
    description: "Stop a profile (login state persists).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "veltab_delete_profile",
    description:
      "Delete a profile and its data (delete_data=false keeps the data on self-hosted; Cloud always deletes).",
    inputSchema: {
      type: "object",
      properties: {
        delete_data: { type: "boolean" },
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_calibrate_profile",
    description: "Calibrate timezone/language to exit IP.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "veltab_geo",
    description:
      "Detect exit IP geo, optionally through a proxy. Cloud narrows this: arbitrary proxy probing is unsupported there, use veltab_calibrate_profile or the profile proxyCheck.",
    inputSchema: {
      type: "object",
      properties: { proxy: { type: "string" } },
    },
  },
  {
    name: "veltab_list_proxies",
    description:
      "List the account's proxy library with each entry's detected exit (exitIp, exitCountry, exitRegion, exitCity, exitTimezone, exitLanguage, recorded when the proxy was added, changed, or last tested). Choose a proxy by its exit country/city/timezone, then pass its id to the proxy bind call or its URI to veltab_create_profile. Entries whose detection has not succeeded carry null exit fields and a status of unknown or failed.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "veltab_takeover_url",
    description: "Human takeover URL. mode watch (default, view-only) or control (lease).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        mode: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_cdp_url",
    description:
      "CDP endpoint for Playwright connectOverCDP. Not available for firefox profiles: that engine exposes no CDP endpoint, use veltab_playwright_url or the MCP page tools for automation instead.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "veltab_playwright_url",
    description:
      'Playwright (Juggler) endpoint for firefox profiles. Patched Playwright (< 1.63) only: firefox.connect(url, { headers: { Authorization: "Bearer <API key>" } }). One client at a time; the browser must be running. Not available for chromium profiles (use veltab_cdp_url).',
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "veltab_lease",
    description: "Check or release the human control lease.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string" },
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_screenshot",
    description: "Screenshot current page (JPEG).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        tab_id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_snapshot",
    description: "List interactive elements with refs for click/type.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        tab_id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_click",
    description: "Click by ref, selector, or x/y.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        ref: { type: "integer" },
        selector: { type: "string" },
        tab_id: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_type",
    description: "Type into element by ref or selector.",
    inputSchema: {
      type: "object",
      properties: {
        clear: { type: "boolean" },
        id: { type: "string" },
        ref: { type: "integer" },
        selector: { type: "string" },
        submit: { type: "boolean" },
        tab_id: { type: "string" },
        text: { type: "string" },
      },
      required: ["id", "text"],
    },
  },
  {
    name: "veltab_scroll",
    description: "Scroll by dy or element into view.",
    inputSchema: {
      type: "object",
      properties: {
        dy: { type: "number" },
        id: { type: "string" },
        ref: { type: "integer" },
        selector: { type: "string" },
        tab_id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_wait_for",
    description: "Wait for text or selector (timeout_ms clamped to 60000).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        selector: { type: "string" },
        tab_id: { type: "string" },
        text: { type: "string" },
        timeout_ms: { type: "integer" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_tabs",
    description: "List/new/close/activate tabs.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string" },
        id: { type: "string" },
        tab_id: { type: "string" },
        url: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_downloads",
    description: "List downloads or fetch one as base64.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string" },
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_upload",
    description: "Upload base64 file into a file input.",
    inputSchema: {
      type: "object",
      properties: {
        content_base64: { type: "string" },
        filename: { type: "string" },
        id: { type: "string" },
        ref: { type: "integer" },
        selector: { type: "string" },
        tab_id: { type: "string" },
      },
      required: ["id", "filename", "content_base64"],
    },
  },
  {
    name: "veltab_navigate",
    description: "Navigate current tab and wait for load.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        tab_id: { type: "string" },
        url: { type: "string" },
      },
      required: ["id", "url"],
    },
  },
  {
    name: "veltab_evaluate",
    description: "Evaluate JavaScript in current page.",
    inputSchema: {
      type: "object",
      properties: {
        expression: { type: "string" },
        id: { type: "string" },
        tab_id: { type: "string" },
      },
      required: ["id", "expression"],
    },
  },
  {
    name: "veltab_page_text",
    description: "Visible page text, truncated.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        max_chars: { type: "integer" },
        tab_id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "veltab_list_vault_entries",
    description:
      "List secure store entries, metadata only (never passwords). Optional q matches name, site and username.",
    inputSchema: {
      type: "object",
      properties: { q: { type: "string" } },
    },
  },
  {
    name: "veltab_reveal_vault_entry",
    description:
      "Reveal one secure store entry's password by entry id. Entries whose agent permission is ask-first refuse API-key callers with VAULT_APPROVAL_REQUIRED; every reveal is audited.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
];

export const MCP_TOOL_NAMES: string[] = MCP_TOOLS.map((tool) => tool.name);
