/**
 * The profile domain model: validation and small derivations,
 * ported from the open-source Go agent (internal/profile) and
 * shared by both editions. Pure functions only — no I/O.
 */

import { DEFAULTS, isEngineId, type EngineId } from "@veltab/contract";

export { DEFAULTS };

export const SEED_MIN = DEFAULTS.seedMin;
export const SEED_MAX_EXCLUSIVE = DEFAULTS.seedMax + 1;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Validate a fingerprint seed. Zero is allowed only as the
 * "random" sentinel when allowZero.
 */
export function validateSeed(seed: number, allowZero: boolean): void {
  if (seed === 0 && allowZero) return;
  if (!Number.isInteger(seed) || seed < SEED_MIN || seed >= SEED_MAX_EXCLUSIVE) {
    throw new ValidationError(`seed must be in [${SEED_MIN}, ${SEED_MAX_EXCLUSIVE})`);
  }
}

/** Random seed in [1, 2^31); never 0. */
export function randomSeed(): number {
  return SEED_MIN + Math.floor(Math.random() * (SEED_MAX_EXCLUSIVE - 1));
}

/** Launch screens, picked by seed (mirrors the image entrypoint). */
export const SCREENS = [
  "1920x1080x24",
  "1536x864x24",
  "1440x900x24",
  "1366x768x24",
  "2560x1440x24",
] as const;

/**
 * Screen size for any seed value, including out-of-range seeds
 * from old backups, without throwing.
 */
export function screenForSeed(seed: number): string {
  const n = SCREENS.length;
  let idx = Math.trunc(seed) % n;
  if (idx < 0) idx += n;
  return SCREENS[idx]!;
}

/** "WxH" for a seed (the value sites see as screen.width/height). */
export function screenSizeForSeed(seed: number): string {
  const screen = screenForSeed(seed);
  const cut = screen.lastIndexOf("x");
  return cut > 0 ? screen.slice(0, cut) : screen;
}

const LANGUAGE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/**
 * Validate a BCP 47 language tag and canonicalize casing
 * (en-us -> en-US, zh_hans -> zh-Hans). "auto" passes through.
 */
export function normalizeLanguage(value: string): string {
  const trimmed = value.trim().replaceAll("_", "-");
  if (trimmed === "auto") return trimmed;
  if (!LANGUAGE_TAG.test(trimmed)) {
    throw new ValidationError(
      `invalid language ${JSON.stringify(value)} (want a BCP 47 tag like en-US)`,
    );
  }
  const parts = trimmed.split("-");
  parts[0] = parts[0]!.toLowerCase();
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.length === 2) parts[i] = part.toUpperCase();
    else if (part.length === 4) parts[i] = part[0]!.toUpperCase() + part.slice(1).toLowerCase();
    else parts[i] = part.toLowerCase();
  }
  return parts.join("-");
}

const UTC_ALIASES = new Set(["utc", "etc/utc", "gmt", "etc/gmt", "zulu", "etc/zulu"]);

let ianaZones: Set<string> | null = null;
function ianaZoneSet(): Set<string> {
  ianaZones ??= new Set(Intl.supportedValuesOf("timeZone"));
  return ianaZones;
}

function titleCaseSegment(segment: string): string {
  let out = "";
  let wordStart = true;
  for (const char of segment) {
    if (char === "_" || char === "-" || char === "+") {
      out += char;
      wordStart = true;
      continue;
    }
    out += wordStart ? char.toUpperCase() : char.toLowerCase();
    wordStart = false;
  }
  return out;
}

/**
 * Validate an IANA timezone name and canonicalize casing
 * (america/new_york -> America/New_York). "auto" passes through.
 */
export function normalizeTimezone(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "auto") return trimmed;
  if (trimmed === "") {
    throw new ValidationError("timezone is required (want an IANA name like America/New_York)");
  }
  if (UTC_ALIASES.has(trimmed.toLowerCase())) return "UTC";
  const candidate = trimmed.replaceAll(" ", "_");
  const zones = ianaZoneSet();
  if (zones.has(candidate)) return candidate;
  const canonical = candidate.split("/").map(titleCaseSegment).join("/");
  if (zones.has(canonical)) return canonical;
  throw new ValidationError(
    `invalid timezone ${JSON.stringify(value)} (want an IANA name like America/New_York)`,
  );
}

/** http(s) or about:blank; returns the normalized URL. */
export function normalizeStartUrl(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") return "";
  if (trimmed.toLowerCase() === "about:blank") return "about:blank";
  for (const char of trimmed) {
    if (/\s/.test(char) || (char.charCodeAt(0) < 0x20 && char !== "\t")) {
      throw new ValidationError(`invalid startUrl ${JSON.stringify(value)}`);
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(`invalid startUrl ${JSON.stringify(value)}`);
  }
  const scheme = parsed.protocol.slice(0, -1).toLowerCase();
  if (scheme !== "http" && scheme !== "https") {
    throw new ValidationError("startUrl must use http, https, or about:blank");
  }
  if (!parsed.host) throw new ValidationError("startUrl must include a host");
  return `${scheme}://${parsed.host.toLowerCase()}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 32;
const MAX_NAME_RUNES = 64;

/** Trim, deduplicate (case-insensitively), and bound a tag list. */
export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    if (tag === "") continue;
    if ([...tag].length > MAX_TAG_LENGTH) {
      throw new ValidationError(`tag ${JSON.stringify(tag)} exceeds ${MAX_TAG_LENGTH} characters`);
    }
    if (tag.includes(",")) {
      throw new ValidationError(`tag ${JSON.stringify(tag)} must not contain a comma`);
    }
    for (const char of tag) {
      const code = char.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) {
        throw new ValidationError(`tag ${JSON.stringify(tag)} contains control characters`);
      }
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  if (out.length > MAX_TAGS) {
    throw new ValidationError(`at most ${MAX_TAGS} tags are allowed`);
  }
  return out;
}

/** Validate a profile display name. */
export function validateName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") throw new ValidationError("name is required");
  if ([...trimmed].length > MAX_NAME_RUNES) {
    throw new ValidationError(`name exceeds ${MAX_NAME_RUNES} characters`);
  }
  for (const char of trimmed) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      throw new ValidationError("name contains control characters");
    }
  }
  return trimmed;
}

/** windows | macos | linux; empty means unspecified (windows). */
export function validatePlatform(platform: string): void {
  if (platform !== "" && platform !== "windows" && platform !== "macos" && platform !== "linux") {
    throw new ValidationError("platform must be one of windows, macos, linux");
  }
}

/** chromium | firefox; empty is rejected (callers apply the default). */
export function validateEngine(engine: string): void {
  if (!isEngineId(engine)) {
    throw new ValidationError("engine must be one of chromium, firefox");
  }
}

/** Resolve the effective engine: the stored value or the default. */
export function effectiveEngine(engine: string | null, fallback: EngineId): EngineId {
  return engine !== "" && engine !== null && isEngineId(engine) ? engine : fallback;
}

/**
 * True when proxy is the redacted form served by `maskProxyUri`.
 * Accepting it back would silently destroy stored credentials.
 */
export function isMaskedProxy(proxy: string): boolean {
  return proxy.includes("***@") || proxy.includes("***:");
}

// ---------------------------------------------------------------------------
// Record

/** Fingerprint platform values the entrypoint understands. */
export type ProfilePlatform = "windows" | "macos" | "linux";

/**
 * One persistent browser identity, as the domain owns it. Editions
 * persist this through their ProfileRepo port.
 */
export interface ProfileRecord {
  id: string;
  displayName: string;
  /** Integer in [seedMin, seedMax); pinned at creation. */
  seed: number;
  timezone: string;
  language: string;
  /** Upstream proxy URI with credentials; never leaves the server. */
  proxyUri: string | null;
  /**
   * Standalone proxy-library entry this profile is bound to
   * (proxies/<id>); null = direct fill-in or no proxy. The gateway
   * resolves the entry's URI into proxyUri on bind; a direct
   * proxyUri edit clears the binding.
   */
  proxyId?: string | null;
  /** Engine pinned at creation (empty rows keep the edition default). */
  engine: EngineId | "";
  /** windows | macos | linux; empty = windows. */
  platform: string;
  /** Explicit launch screen "WxH"; null = seed-derived. */
  screenOverride: string | null;
  /** Installed extension directory names (server-derived). */
  extensions: string[];
  /** KasmVNC control secret (server-side only, never on the wire). */
  kasmPassword: string;
  tags: string[];
  startUrl: string | null;
  /** Launch-time camera passthrough. */
  cameraPassthrough: boolean;
  /** Minutes of idle before auto-stop; null = edition default. */
  idleStopMinutes: number | null;
  /** Hours between scheduled snapshots; null = off. The service tick schedules them. */
  autoSnapshotHours?: number | null;
  /** ISO time of the last scheduled snapshot; null = none yet. */
  lastAutoSnapshotAt?: string | null;
  /** Pinned-to-top marker; persisted by every edition. */
  pinned?: boolean;
  /** Cloud only: resident-slot marker (plan entitlement, unset self-hosted). */
  resident?: boolean;
  createdAt: string;
  updatedAt: string;
}
