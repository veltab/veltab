/**
 * Device-kind descriptors: the extension point for non-browser
 * devices (for example a cloud phone). A device kind changes the
 * image and the screen/automation channel shapes while the
 * container Runtime contract stays identical. The initial catalog
 * carries only the browser device; adding a kind is data plus one
 * descriptor and one image line, not a runtime change.
 */

import type { EngineId, ServiceName } from "@veltab/contract";
import { DEFAULT_ENGINE_IMAGES, type EngineImages } from "./engines";

export interface DeviceKindDescriptor {
  id: string;
  /** Resolve the image for this device kind (engine-selected for browsers). */
  image(engine: EngineId, images?: Partial<EngineImages>): string;
  /** The human watch/takeover channel service and entry path. */
  screen: { service: ServiceName; path: string };
  /**
   * Automation comes from the engine descriptor (CDP or the
   * in-image bridge); a future kind with another protocol adds its
   * own automation module instead of reusing this value.
   */
  automation: "engine";
}

export const DEVICE_KINDS: Record<string, DeviceKindDescriptor> = {
  browser: {
    id: "browser",
    image: (engine, images) =>
      engine === "chromium"
        ? (images?.chromium ?? DEFAULT_ENGINE_IMAGES.chromium)
        : (images?.firefox ?? DEFAULT_ENGINE_IMAGES.firefox),
    screen: { service: "kasmvnc", path: "/vnc.html" },
    automation: "engine",
  },
};

export function deviceKind(id: string): DeviceKindDescriptor | undefined {
  return DEVICE_KINDS[id];
}
