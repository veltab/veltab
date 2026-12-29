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

/**
 * The screen the Chromium engine's persona draw reports for a
 * seed when nothing pins it: the value sites would see as
 * screen.width/height and screen.availWidth/availHeight.
 *
 * Launches never rely on this draw for geometry: the image
 * entrypoint pins the engine's screen flags to the framebuffer
 * (the profile's effective screen), so the reported screen equals
 * the display by construction (ADR-0056). This function stays the
 * single source for the unpinned draw — the guest screen fallback
 * and the reference the selfcheck's coherence assertions are
 * documented against.
 */
export interface PersonaScreen {
  width: number;
  height: number;
  availWidth: number;
  availHeight: number;
}

const MASK64 = (1n << 64n) - 1n;

/**
 * The persona master seed: the SplitMix64 finalizer over
 * seed + the golden-gamma increment, exactly as the engine's
 * persona derivation computes it.
 */
function personaMasterSeed(seed: number): bigint {
  const finite = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  let m = (BigInt.asUintN(64, BigInt(finite)) + 0x9e3779b97f4a7c15n) & MASK64;
  m = ((m ^ (m >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  m = ((m ^ (m >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return m ^ (m >> 31n);
}

/**
 * MT19937-64 over BigInt, bit-exact with the C++ engine's
 * std::mt19937_64 (same seeding recurrence, twist and tempering),
 * plus the std::generate_canonical<double, 53> reading the
 * engine's weighted draws consume: one 64-bit output scaled by
 * 2^64. The double conversion rounds the output to 53 bits,
 * exactly like the C++ cast.
 */
class PersonaRng {
  private state: bigint[] = [];
  private index = 312;

  constructor(seed: bigint) {
    this.state = new Array<bigint>(312);
    this.state[0] = seed & MASK64;
    for (let i = 1; i < 312; i++) {
      const prev = this.state[i - 1]!;
      this.state[i] =
        (6364136223846793005n * (prev ^ (prev >> 62n)) + BigInt(i)) & MASK64;
    }
  }

  private twist(): void {
    for (let i = 0; i < 312; i++) {
      const x =
        (this.state[i]! & 0xffffffff80000000n) |
        (this.state[(i + 1) % 312]! & 0x7fffffffn);
      let xA = x >> 1n;
      if (x & 1n) xA ^= 0xb5026f5aa96619e9n;
      this.state[i] = this.state[(i + 156) % 312]! ^ xA;
    }
    this.index = 0;
  }

  /** Next tempered 64-bit output. */
  next(): bigint {
    if (this.index >= 312) this.twist();
    let y = this.state[this.index++]!;
    y ^= (y >> 29n) & 0x5555555555555555n;
    y ^= (y << 17n) & 0x71d67fffeda60000n;
    y ^= (y << 37n) & 0xfff7eee000000000n;
    y ^= y >> 43n;
    return y & MASK64;
  }

  /** One weighted draw (std::discrete_distribution semantics). */
  pick(weights: readonly number[]): number {
    let sum = 0;
    for (const w of weights) sum += w;
    const u = Number(this.next()) / 18446744073709551616;
    let cumulative = 0;
    for (let i = 0; i < weights.length; i++) {
      cumulative += weights[i]! / sum;
      if (cumulative > u) return i;
    }
    return weights.length - 1;
  }
}

/** Persona draw 1: Windows version pool (weights only matter here). */
const PERSONA_VERSION_WEIGHTS = [0.55, 0.2, 0.15, 0.1] as const;
/** Persona draw 2: hardware tier pool. */
const PERSONA_TIER_WEIGHTS = [0.62, 0.3, 0.06, 0.02] as const;
/** Persona draw 3: hardware concurrency pool, per tier. */
const PERSONA_CORE_WEIGHTS: readonly (readonly number[])[] = [
  [0.55, 0.2, 0.25],
  [0.6, 0.25, 0.15],
  [0.3, 0.55, 0.15],
  [0.3, 0.4, 0.3],
];
/** Persona draw 4: device memory pool, per tier. */
const PERSONA_MEMORY_WEIGHTS: readonly (readonly number[])[] = [
  [0.3, 0.7],
  [0.4, 0.6],
  [0.55, 0.45],
  [0.65, 0.35],
];

/**
 * Persona draw 5: the screen pool. availHeight is height - 40
 * (a taskbar) except the second entry, a taskbar-less variant
 * that reports the full height.
 */
const PERSONA_SCREENS: readonly (PersonaScreen & { weight: number })[] = [
  { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, weight: 0.34 },
  { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080, weight: 0.06 },
  { width: 1366, height: 768, availWidth: 1366, availHeight: 728, weight: 0.15 },
  { width: 1536, height: 864, availWidth: 1536, availHeight: 824, weight: 0.12 },
  { width: 1440, height: 900, availWidth: 1440, availHeight: 860, weight: 0.05 },
  { width: 2560, height: 1440, availWidth: 2560, availHeight: 1400, weight: 0.1 },
  { width: 1680, height: 1050, availWidth: 1680, availHeight: 1010, weight: 0.04 },
  { width: 1600, height: 900, availWidth: 1600, availHeight: 860, weight: 0.04 },
  { width: 3840, height: 2160, availWidth: 3840, availHeight: 2120, weight: 0.1 },
];

/**
 * The screen the persona draw assigns to a seed, replicating the
 * engine's derivation draw for draw (version, tier, cores and
 * memory draws are consumed in source order before the screen
 * draw, so the whole sequence is reproduced, not just the last
 * pick). Valid for any seed value, including out-of-range seeds
 * from old backups, without throwing. Pinned against the engine
 * reference implementation by a 10,000-seed oracle test
 * (test/model.test.ts).
 */
export function screenForSeed(seed: number): PersonaScreen {
  const rng = new PersonaRng(personaMasterSeed(seed));
  rng.pick(PERSONA_VERSION_WEIGHTS);
  const tier = rng.pick(PERSONA_TIER_WEIGHTS);
  rng.pick(PERSONA_CORE_WEIGHTS[tier]!);
  rng.pick(PERSONA_MEMORY_WEIGHTS[tier]!);
  const drawn = PERSONA_SCREENS[
    rng.pick(PERSONA_SCREENS.map((s) => s.weight))
  ]!;
  return {
    width: drawn.width,
    height: drawn.height,
    availWidth: drawn.availWidth,
    availHeight: drawn.availHeight,
  };
}

/** "WxH" for a seed (the unpinned draw's screen.width/height). */
export function screenSizeForSeed(seed: number): string {
  const screen = screenForSeed(seed);
  return `${screen.width}x${screen.height}`;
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
