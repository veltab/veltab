/**
 * Upgrade gate contract (@veltab/console): the host application
 * (Veltab Cloud web) provides an implementation via UpgradeGateContext
 * to open its plan-upgrade dialog when a user hits an entitlement or
 * quota boundary. When no provider is mounted (the open-source edition
 * or standalone player embeddings), useUpgradeGate() returns null and
 * callers fall back to their existing disabled control or localized
 * toast/inline error presentation.
 */
import { createContext, useContext } from "react";

export type UpgradeReason =
  | "quality"
  | "active-hours"
  | "concurrency"
  | "resident-slots";

export const UpgradeGateContext = createContext<
  ((reason: UpgradeReason) => void) | null
>(null);

export function useUpgradeGate(): ((reason: UpgradeReason) => void) | null {
  return useContext(UpgradeGateContext);
}
