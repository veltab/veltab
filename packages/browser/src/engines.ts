/**
 * Engine descriptors: the runtime behavior attached to each entry
 * of the @veltab/contract catalog. The catalog is data; a
 * descriptor is the code that drives one engine — how its guest
 * environment is derived and how readiness is probed. Adding an
 * engine = one catalog entry + one descriptor + one image variant.
 */

import { engineById, type EngineId, type GuestSpec, type QualityTier } from "@veltab/contract";
import { gpuPersonaFor } from "./gpu-persona";
import { screenForSeed } from "./model";

/** Engine image reference, overridable per deployment. */
export interface EngineImages {
  chromium: string;
  firefox: string;
}

/** Default image references (CI pins versions at build time). */
export const DEFAULT_ENGINE_IMAGES: EngineImages = {
  chromium: "ghcr.io/veltab/veltab-browser:chromium-latest",
  firefox: "ghcr.io/veltab/veltab-browser:firefox-latest",
};

export interface EngineDescriptor {
  id: EngineId;
  image(images?: Partial<EngineImages>): string;
  /**
   * Derive this engine's guest environment from a profile record.
   * Engine-specific extras (the chromium GPU persona) live here.
   */
  guestSpec(profile: GuestSpecInput, defaults: EngineDefaults): GuestSpec;
  /**
   * The service the control plane probes for readiness: cdp for
   * chromium, bridge-ws for firefox.
   */
  readinessService: import("@veltab/contract").ServiceName;
}

export interface GuestSpecInput {
  seed: number;
  engine: EngineId;
  timezone: string;
  language: string;
  /** windows | macos | linux; empty = windows. */
  platform: string;
  /** Explicit launch screen "WxH"; empty = seed-derived. */
  screenOverride?: string | null;
  /** KasmVNC control secret (server-side). */
  kasmPassword?: string;
  proxyUri?: string | null;
  startUrl?: string | null;
  cameraPassthrough?: boolean;
}

export interface EngineDefaults {
  qualityTier?: QualityTier | null;
  snapshotToken?: string;
}

function effectivePlatform(platform: string): string {
  return platform === "" ? "windows" : platform;
}

/**
 * Guest screen for a profile, in the contract's WxHx24 form: the
 * explicit override when one is set, else the seed-derived screen
 * (the persona draw, see screenForSeed). The record stores the
 * override in the wire display form (WxH), so the color depth is
 * appended here.
 */
function guestScreen(profile: GuestSpecInput): string {
  const override = profile.screenOverride?.trim();
  if (!override) {
    const drawn = screenForSeed(profile.seed);
    return `${drawn.width}x${drawn.height}x24`;
  }
  return /^\d+x\d+$/.test(override) ? `${override}x24` : override;
}

/**
 * The guest screen as parsed dimensions: the value the launch
 * pins the engine's reported screen to (the image entrypoint
 * derives its screen flags from the same SCREEN geometry), and
 * the value the selfcheck asserts the running browser against.
 */
export function guestScreenSize(
  profile: Pick<GuestSpecInput, "seed" | "screenOverride">,
): { width: number; height: number } {
  const override = profile.screenOverride?.trim();
  if (override) {
    const match = /^(\d+)x(\d+)(?:x\d+)?$/.exec(override);
    if (match) return { width: Number(match[1]), height: Number(match[2]) };
  }
  const drawn = screenForSeed(profile.seed);
  return { width: drawn.width, height: drawn.height };
}

const chromium: EngineDescriptor = {
  id: "chromium",
  image: (images) => (images?.chromium ?? DEFAULT_ENGINE_IMAGES.chromium),
  readinessService: "cdp",
  guestSpec: (profile, defaults) => ({
    seed: profile.seed,
    engine: "chromium",
    timezone: profile.timezone,
    language: profile.language,
    screen: guestScreen(profile),
    platform: effectivePlatform(profile.platform),
    kasmPassword: profile.kasmPassword,
    proxyUri: profile.proxyUri,
    startUrl: profile.startUrl,
    qualityTier: defaults.qualityTier,
    cameraPassthrough: profile.cameraPassthrough,
    // The chromium engine reports a seed-derived GPU persona.
    gpu: gpuPersonaFor(profile.seed, effectivePlatform(profile.platform)),
    snapshotToken: defaults.snapshotToken,
  }),
};

const firefox: EngineDescriptor = {
  id: "firefox",
  image: (images) => (images?.firefox ?? DEFAULT_ENGINE_IMAGES.firefox),
  readinessService: "bridgeWs",
  guestSpec: (profile, defaults) => ({
    seed: profile.seed,
    engine: "firefox",
    timezone: profile.timezone,
    language: profile.language,
    screen: guestScreen(profile),
    platform: effectivePlatform(profile.platform),
    kasmPassword: profile.kasmPassword,
    proxyUri: profile.proxyUri,
    startUrl: profile.startUrl,
    qualityTier: defaults.qualityTier,
    cameraPassthrough: false, // the firefox engine has no camera ingest path
    snapshotToken: defaults.snapshotToken,
  }),
};

const DESCRIPTORS: Record<EngineId, EngineDescriptor> = { chromium, firefox };

/** The descriptor for a catalog engine id. */
export function engineDescriptor(id: EngineId): EngineDescriptor {
  if (!engineById(id)) throw new Error(`unknown engine ${id}`);
  return DESCRIPTORS[id]!;
}
