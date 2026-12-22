/**
 * The fingerprint engine catalog: the creation-time choices and
 * their capability facts (ADR: two engines, public names only).
 *
 * Engine ids are the public names — `chromium` and `firefox`. The
 * upstream browser projects an engine is built from appear only in
 * the image build scripts (download pins) and ADRs, never in the
 * API, MCP surface, console copy, docs, or image tags.
 */

/** Public engine ids. Never expose upstream project names here. */
export type EngineId = "chromium" | "firefox";

/** Capability facts for one fingerprint engine. */
export interface EngineCapabilities {
  /** Passes strict sign-in gates (e.g. Google); the other engine is rejected. */
  strictSignIn: boolean;
  /** Exposes a direct CDP endpoint for external automation. */
  cdp: boolean;
  /** Supports fake-camera passthrough. */
  camera: boolean;
  /** Exposes a Playwright (Juggler) endpoint for external automation (hosted gateway). */
  playwright: boolean;
}

export interface EngineDefinition {
  id: EngineId;
  /** Brand name shown in the console; never translated. */
  name: string;
  /**
   * How the browser is driven from the outside: `cdp` exposes the
   * DevTools protocol directly; `bridge` drives the in-image
   * automation bridge (Playwright over its WebSocket).
   */
  automation: "cdp" | "bridge";
  capabilities: EngineCapabilities;
}

/** The engine catalog, in creation-dialog order. */
export const ENGINES: EngineDefinition[] = [
  {
    id: "chromium",
    name: "Chromium",
    automation: "cdp",
    capabilities: {
      strictSignIn: false,
      cdp: true,
      camera: true,
      playwright: false,
    },
  },
  {
    id: "firefox",
    name: "Firefox",
    automation: "bridge",
    capabilities: {
      strictSignIn: true,
      cdp: false,
      camera: false,
      playwright: true,
    },
  },
];

/**
 * This edition's default engine, used when a create omits `engine`.
 * (The hosted edition's default lives in the cloud repo, not in
 * this contract.)
 */
export const DEFAULT_ENGINE: EngineId = "chromium";

export function isEngineId(value: unknown): value is EngineId {
  return value === "chromium" || value === "firefox";
}

export function engineById(id: string): EngineDefinition | undefined {
  return ENGINES.find((engine) => engine.id === id);
}

/** Engines that support a given capability fact. */
export function enginesWith(
  fact: keyof EngineCapabilities,
): EngineDefinition[] {
  return ENGINES.filter((engine) => engine.capabilities[fact]);
}
