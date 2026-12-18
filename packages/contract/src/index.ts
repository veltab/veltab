// Code generated from packages/contract/contract.json by packages/contract/scripts/generate.mjs. DO NOT EDIT.

/** Contract version; bump on breaking changes. */
export const CONTRACT_VERSION = 1;

export const DEFAULTS = {
  "idleStopMinutes": 30,
  "leaseMinutes": 10,
  "maxSnapshotsPerProfile": 10,
  "mcpMaxBodyBytes": 33554432,
  "screenshotQuality": 55,
  "seedMax": 2147483647,
  "seedMin": 1,
  "takeoverDefaultMode": "watch",
  "waitForMaxTimeoutMs": 60000
} as const;

export const SEMANTICS = {
  "createStart": "Creating a profile does not start it unless start=true (REST /v1 and MCP in both editions). The open-source legacy /api/profiles route keeps its historical auto-start default.",
  "errorShape": "Errors use the AIP-193 google.rpc.Status JSON shape: {error:{code,message,status,details?}} where code is the HTTP status and status is the canonical google.rpc code name. Machine-readable reasons ride in details[0] as google.rpc.ErrorInfo.",
  "lease": "Watch mode is a view-only stream that never disturbs automation. Control mode holds a human lease for leaseMinutes (heartbeat extends it); while a human lease is held, automation page operations and CDP are refused and the error names the lease holder class, never a private holder id in Cloud responses. Releasing requires the holder or an explicit force flag from an authorized caller.",
  "profileName": "Profile names are unique per account (Cloud) / per instance (open source). Creating, renaming, or cloning to an existing name fails with 409 ALREADY_EXISTS and reason PROFILE_NAME_EXISTS.",
  "seed": "Fingerprint seeds are integers in [seedMin, seedMax]. An absent seed on create means 'assign a random seed in range'; an explicit seed outside the range (including 0) is INVALID_ARGUMENT on create, update, clone, and MCP.",
  "snapshots": "A profile keeps at most maxSnapshotsPerProfile snapshots. Creating a snapshot beyond the cap prunes the oldest one(s); every prune is written to the audit log.",
  "takeover": "A takeover URL defaults to mode=watch (view-only). mode=control acquires the human lease. Tokens are short-lived (leaseMinutes) and scoped to one profile and mode. The takeover-url response also carries wsUrl: an absolute ws/wss URL pointing straight at the KasmVNC websocket endpoint (same mode and token); the shared console player frames the KasmVNC client page (url) inside its own shell instead of embedding a third-party page. Watch is enforced server-side by the read-only Kasm user the gateway proxies to, and the response carries qualityTier (the server-side KasmVNC quality cap in force) plus clearQualityEntitled so the player can lock its clear option when the tier does not include it. A lease action of 'watch' is a presence heartbeat: it registers or refreshes the caller as a watcher (driving the viewer count) without touching the control lease, and read-only identities may send it.",
  "engine": "A profile's engine is fixed at creation. Changing engine on an existing profile is not supported (recreate the profile); the stored value never changes when the platform default changes."
} as const;

/** Capability facts for one fingerprint engine (ADR-0027). */
export interface EngineCapabilities {
  /** Passes strict sign-in gates (e.g. Google); the Chromium engines are rejected. */
  strictSignIn: boolean;
  /** Exposes a direct CDP endpoint for external automation. */
  cdp: boolean;
  /** Supports fake-camera passthrough. */
  camera: boolean;
  /** Exposes a Playwright (Juggler) endpoint for external automation (cloud gateway). */
  playwright: boolean;
}

export interface EngineDefinition {
  id: string;
  /** Brand name shown in the console; never translated. */
  name: string;
  /** The platform primary engine (pre-selected at creation). Exactly one. */
  primary: boolean;
  capabilities: EngineCapabilities;
}

/** The fingerprint engine catalog: creation-time choices and their capability facts. */
export const ENGINES: EngineDefinition[] = [
  {
    "id": "camoucat",
    "name": "Camoucat",
    "primary": true,
    "capabilities": {
      "strictSignIn": true,
      "cdp": false,
      "camera": false,
      "playwright": true
    }
  },
  {
    "id": "clearcote",
    "name": "Clearcote",
    "primary": false,
    "capabilities": {
      "strictSignIn": false,
      "cdp": true,
      "camera": true,
      "playwright": false
    }
  },
  {
    "id": "adryfish",
    "name": "Adryfish",
    "primary": false,
    "capabilities": {
      "strictSignIn": false,
      "cdp": true,
      "camera": true,
      "playwright": false
    }
  }
];

/** AIP-193 google.rpc status name -> HTTP code. */
export const ERROR_STATUS_HTTP = {
  "ABORTED": 409,
  "ALREADY_EXISTS": 409,
  "FAILED_PRECONDITION": 412,
  "INTERNAL": 500,
  "INVALID_ARGUMENT": 400,
  "NOT_FOUND": 404,
  "PERMISSION_DENIED": 403,
  "RESOURCE_EXHAUSTED": 429,
  "UNAUTHENTICATED": 401,
  "UNAVAILABLE": 503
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

/**
 * Canonical profile fields. Each edition's wire names are recorded in
 * contract.json (profileFields); this is the shared semantic shape.
 */
export interface ProfileResource {
  /** oss: id · cloud: id */
  id: string;
  /** oss: name · cloud: displayName */
  name: string;
  /** oss: seed · cloud: fingerprintSeed */
  seed: number;
  /** oss: timezone · cloud: timezone */
  timezone: string;
  /** oss: lang · cloud: language */
  language: string;
  /** oss: proxy · cloud: proxyUri · Masked on read in both editions; credentials never leave the server. */
  proxy: string | null;
  /** oss: tags · cloud: tags */
  tags: string[];
  /** oss: startUrl · cloud: startUrl */
  startUrl: string | null;
  /** oss: extensions · cloud: extensions */
  extensions: string[];
  /** oss: createdAt · cloud: createTime */
  createdAt: string;
  /** oss: startedAt · cloud: startedAt */
  startedAt: string | null;
  /** oss: running · cloud: state · Cloud folds running into state (running/stopped/...); open source exposes running + controller. */
  running: boolean;
  /** oss: controller · cloud: controller · idle | automation | human */
  controller: string;
  /** oss: leaseHolder · cloud: leaseHolder */
  leaseHolder: string | null;
  /** oss: leaseExpiresAt · cloud: leaseExpiresAt · Unix milliseconds. */
  leaseExpiresAt: number | null;
  /** oss: — · cloud: idleStopMinutes · Per-profile in Cloud (null = inherit account, then platform default 30); a global IDLE_STOP_MINUTES setting (default 30) in open source. */
  idleStopMinutes: number;
  /** oss: — · cloud: backend · Cloud only: containers | docker-node. Open source is always local Docker. */
  backend: string;
  /** oss: — · cloud: resident · Cloud only (pricing v3): occupies one resident slot, does not idle-stop, and its active seconds are metered outside the account pool up to the fair-use cap. Open source has no resident slots. */
  resident: boolean;
  /** oss: — · cloud: pinned · Cloud only: user-pinned profile. Pinned profiles sort first (pinned group first, creation order inside each group) in the console list and the detail rail. Open source does not persist it yet; the console gates pin controls on the adapter capability. */
  pinned: boolean;
  /** oss: cameraPassthrough · cloud: cameraPassthrough · Camera passthrough (default false): launch-time setting; when true the browser starts with a fake camera device fed by the console player's local-camera capture over the gateway camera channel (one binary JPEG frame per message, 480p max). Changing it on a running profile is FAILED_PRECONDITION, like proxy. The takeover-url response carries cameraPassthrough and, when enabled, cameraWsUrl. */
  cameraPassthrough: boolean;
  /** oss: platform · cloud: platform · Per-profile fingerprint platform (windows | macos | linux), driven by the FINGERPRINT_PLATFORM environment variable the browser entrypoint passes to --fingerprint-platform. Empty/unspecified means windows. The node agent previously never carried this field, so the platform was always windows on nodes; it now stores the field per profile and delivers it via containerEnv (changing it recreates the container, like proxy). */
  platform: string | null;
  /** oss: engine · cloud: engine · Per-profile fingerprint engine (camoucat | clearcote | adryfish), chosen at creation and pinned for the profile's life: it never follows later platform-default changes. Empty/unspecified on the agent means adryfish, which is also how profiles created before this field existed behave (Cloud backfills stored profiles to adryfish; new Cloud profiles default to camoucat, the platform's primary engine; at creation any user may choose any engine in the engines catalog (ADR-0027), and clearcote and adryfish remain available as alternatives an admin can also switch a stopped profile to). Delivered to the container as BROWSER_ENGINE; the agent selects the browser image and the entrypoint flag set by engine. */
  engine: string | null;
}

export const PROFILE_FIELDS = [
  {
    "canonical": "id",
    "cloud": "id",
    "oss": "id",
    "type": "string"
  },
  {
    "canonical": "name",
    "cloud": "displayName",
    "oss": "name",
    "type": "string"
  },
  {
    "canonical": "seed",
    "cloud": "fingerprintSeed",
    "oss": "seed",
    "type": "integer"
  },
  {
    "canonical": "timezone",
    "cloud": "timezone",
    "oss": "timezone",
    "type": "string"
  },
  {
    "canonical": "language",
    "cloud": "language",
    "oss": "lang",
    "type": "string"
  },
  {
    "canonical": "proxy",
    "cloud": "proxyUri",
    "note": "Masked on read in both editions; credentials never leave the server.",
    "oss": "proxy",
    "type": "string?"
  },
  {
    "canonical": "tags",
    "cloud": "tags",
    "oss": "tags",
    "type": "string[]"
  },
  {
    "canonical": "startUrl",
    "cloud": "startUrl",
    "oss": "startUrl",
    "type": "string?"
  },
  {
    "canonical": "extensions",
    "cloud": "extensions",
    "oss": "extensions",
    "type": "string[]"
  },
  {
    "canonical": "createdAt",
    "cloud": "createTime",
    "oss": "createdAt",
    "type": "string"
  },
  {
    "canonical": "startedAt",
    "cloud": "startedAt",
    "oss": "startedAt",
    "type": "string?"
  },
  {
    "canonical": "running",
    "cloud": "state",
    "note": "Cloud folds running into state (running/stopped/...); open source exposes running + controller.",
    "oss": "running",
    "type": "boolean"
  },
  {
    "canonical": "controller",
    "cloud": "controller",
    "note": "idle | automation | human",
    "oss": "controller",
    "type": "string"
  },
  {
    "canonical": "leaseHolder",
    "cloud": "leaseHolder",
    "oss": "leaseHolder",
    "type": "string?"
  },
  {
    "canonical": "leaseExpiresAt",
    "cloud": "leaseExpiresAt",
    "note": "Unix milliseconds.",
    "oss": "leaseExpiresAt",
    "type": "integer?"
  },
  {
    "canonical": "idleStopMinutes",
    "cloud": "idleStopMinutes",
    "note": "Per-profile in Cloud (null = inherit account, then platform default 30); a global IDLE_STOP_MINUTES setting (default 30) in open source.",
    "oss": null,
    "type": "integer"
  },
  {
    "canonical": "backend",
    "cloud": "backend",
    "note": "Cloud only: containers | docker-node. Open source is always local Docker.",
    "oss": null,
    "type": "string"
  },
  {
    "canonical": "resident",
    "cloud": "resident",
    "note": "Cloud only (pricing v3): occupies one resident slot, does not idle-stop, and its active seconds are metered outside the account pool up to the fair-use cap. Open source has no resident slots.",
    "oss": null,
    "type": "boolean"
  },
  {
    "canonical": "pinned",
    "cloud": "pinned",
    "note": "Cloud only: user-pinned profile. Pinned profiles sort first (pinned group first, creation order inside each group) in the console list and the detail rail. Open source does not persist it yet; the console gates pin controls on the adapter capability.",
    "oss": null,
    "type": "boolean"
  },
  {
    "canonical": "cameraPassthrough",
    "cloud": "cameraPassthrough",
    "note": "Camera passthrough (default false): launch-time setting; when true the browser starts with a fake camera device fed by the console player's local-camera capture over the gateway camera channel (one binary JPEG frame per message, 480p max). Changing it on a running profile is FAILED_PRECONDITION, like proxy. The takeover-url response carries cameraPassthrough and, when enabled, cameraWsUrl.",
    "oss": "cameraPassthrough",
    "type": "boolean"
  },
  {
    "canonical": "platform",
    "cloud": "platform",
    "note": "Per-profile fingerprint platform (windows | macos | linux), driven by the FINGERPRINT_PLATFORM environment variable the browser entrypoint passes to --fingerprint-platform. Empty/unspecified means windows. The node agent previously never carried this field, so the platform was always windows on nodes; it now stores the field per profile and delivers it via containerEnv (changing it recreates the container, like proxy).",
    "oss": "platform",
    "type": "string?"
  },
  {
    "canonical": "engine",
    "cloud": "engine",
    "note": "Per-profile fingerprint engine (camoucat | clearcote | adryfish), chosen at creation and pinned for the profile's life: it never follows later platform-default changes. Empty/unspecified on the agent means adryfish, which is also how profiles created before this field existed behave (Cloud backfills stored profiles to adryfish; new Cloud profiles default to camoucat, the platform's primary engine; at creation any user may choose any engine in the engines catalog (ADR-0027), and clearcote and adryfish remain available as alternatives an admin can also switch a stopped profile to). Delivered to the container as BROWSER_ENGINE; the agent selects the browser image and the entrypoint flag set by engine.",
    "oss": "engine",
    "type": "string?"
  }
] as const;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; items?: { type: string } }>;
    required?: string[];
  };
}

/** The 24 MCP tools, identical in both editions (tools/list). */
export const MCP_TOOLS: McpToolDefinition[] = [
  {
    "name": "veltab_list_profiles",
    "description": "List profiles with status.",
    "inputSchema": {
      "type": "object",
      "properties": {}
    }
  },
  {
    "name": "veltab_create_profile",
    "description": "Create a profile (not started unless start=true, matching REST). timezone/lang 'auto' detects from exit IP (through proxy if set). seed must be in [1, 2^31). engine 'camoucat' (default on Cloud) or 'clearcote' or 'adryfish' pins the fingerprint engine at creation.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "engine": {
          "type": "string"
        },
        "lang": {
          "type": "string"
        },
        "language": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "proxy": {
          "type": "string"
        },
        "seed": {
          "type": "integer"
        },
        "start": {
          "type": "boolean"
        },
        "startUrl": {
          "type": "string"
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "timezone": {
          "type": "string"
        }
      },
      "required": [
        "name"
      ]
    }
  },
  {
    "name": "veltab_start_profile",
    "description": "Start a profile. Optional startUrl is saved and opened.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "startUrl": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_stop_profile",
    "description": "Stop a profile (login state persists).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_delete_profile",
    "description": "Delete a profile and its data (delete_data=false keeps the data volume on self-hosted; Cloud always deletes).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "delete_data": {
          "type": "boolean"
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_calibrate_profile",
    "description": "Calibrate timezone/language to exit IP.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_geo",
    "description": "Detect exit IP geo, optionally through a proxy. Cloud narrows this: arbitrary proxy probing is unsupported there, use veltab_calibrate_profile or the profile proxyCheck.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "proxy": {
          "type": "string"
        }
      }
    }
  },
  {
    "name": "veltab_takeover_url",
    "description": "Human takeover URL. mode watch (default, view-only) or control (lease).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "mode": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_cdp_url",
    "description": "CDP endpoint for Playwright connectOverCDP. Not available for camoucat profiles: that engine exposes no CDP endpoint, use veltab_playwright_url (cloud) or the MCP page tools for automation instead.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_playwright_url",
    "description": "Playwright (Juggler) endpoint for camoucat profiles (Veltab Cloud only). Patched Playwright (< 1.63) only: firefox.connect(url) with an Authorization: Bearer <API key> header. Not available for Chromium-engine profiles (use veltab_cdp_url) or in the self-hosted edition.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_lease",
    "description": "Check or release the human control lease.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string"
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_screenshot",
    "description": "Screenshot current page (JPEG).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_snapshot",
    "description": "List interactive elements with refs for click/type.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_click",
    "description": "Click by ref, selector, or x/y.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "ref": {
          "type": "integer"
        },
        "selector": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        },
        "x": {
          "type": "number"
        },
        "y": {
          "type": "number"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_type",
    "description": "Type into element by ref or selector.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "clear": {
          "type": "boolean"
        },
        "id": {
          "type": "string"
        },
        "ref": {
          "type": "integer"
        },
        "selector": {
          "type": "string"
        },
        "submit": {
          "type": "boolean"
        },
        "tab_id": {
          "type": "string"
        },
        "text": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "text"
      ]
    }
  },
  {
    "name": "veltab_scroll",
    "description": "Scroll by dy or element into view.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "dy": {
          "type": "number"
        },
        "id": {
          "type": "string"
        },
        "ref": {
          "type": "integer"
        },
        "selector": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_wait_for",
    "description": "Wait for text or selector (timeout_ms clamped to 60000).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "selector": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        },
        "text": {
          "type": "string"
        },
        "timeout_ms": {
          "type": "integer"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_tabs",
    "description": "List/new/close/activate tabs.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string"
        },
        "id": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        },
        "url": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_downloads",
    "description": "List downloads or fetch one as base64.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "filename": {
          "type": "string"
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_upload",
    "description": "Upload base64 file into a file input.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "content_base64": {
          "type": "string"
        },
        "filename": {
          "type": "string"
        },
        "id": {
          "type": "string"
        },
        "ref": {
          "type": "integer"
        },
        "selector": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "filename",
        "content_base64"
      ]
    }
  },
  {
    "name": "veltab_navigate",
    "description": "Navigate current tab and wait for load.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        },
        "url": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "url"
      ]
    }
  },
  {
    "name": "veltab_evaluate",
    "description": "Evaluate JavaScript in current page.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "expression": {
          "type": "string"
        },
        "id": {
          "type": "string"
        },
        "tab_id": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "expression"
      ]
    }
  },
  {
    "name": "veltab_page_text",
    "description": "Visible page text, truncated.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "max_chars": {
          "type": "integer"
        },
        "tab_id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  },
  {
    "name": "veltab_list_vault_entries",
    "description": "List credential vault entries, metadata only (never passwords). Cloud only; the self-hosted edition has no vault. Optional q matches name, site and username.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "q": {
          "type": "string"
        }
      }
    }
  },
  {
    "name": "veltab_reveal_vault_entry",
    "description": "Reveal one vault entry's password by entry id. Cloud only. Entries whose agent permission is ask-first refuse API-key callers with VAULT_APPROVAL_REQUIRED; every reveal is audited.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ]
    }
  }
];

export const MCP_TOOL_NAMES: string[] = MCP_TOOLS.map((tool) => tool.name);
