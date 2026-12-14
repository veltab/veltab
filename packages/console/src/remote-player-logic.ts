/// <reference path="./novnc.d.ts" />
/**
 * Pure logic for the remote player (kept free of the @novnc/novnc
 * runtime import so it can be unit-tested outside a browser: the
 * novnc package touches window at import time).
 */
import type RFB from "@novnc/novnc";

export type PlayerQuality = "smooth" | "clear";
export type PlayerScale = "fit" | "original" | "stretch";
export type PlayerStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error"
  | "disconnected";

/** RFB quality/compression presets per quality tier. */
export const QUALITY_PRESETS: Record<
  PlayerQuality,
  { qualityLevel: number; compressionLevel: number }
> = {
  smooth: { qualityLevel: 6, compressionLevel: 2 },
  clear: { qualityLevel: 9, compressionLevel: 0 },
};

export const CONNECT_TIMEOUT_MS = 15000;
export const MAX_RECONNECT_ATTEMPTS = 5;
export const WATCH_HEARTBEAT_MS = 60 * 1000;

/** Exponential backoff for auto-reconnect: 1s, 2s, 4s, … capped. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attempt), 15000);
}

/** mm:ss lease clock; minutes may exceed 59 for long leases. */
export function formatLeaseClock(msLeft: number): string {
  const totalSeconds = Math.max(0, Math.floor(msLeft / 1000));
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(
    totalSeconds % 60,
  ).padStart(2, "0")}`;
}

export function applyViewport(rfb: RFB, scale: PlayerScale): void {
  rfb.scaleViewport = scale !== "original";
  rfb.clipViewport = scale === "original";
  rfb.dragViewport = scale === "original";
  rfb.resizeSession = false;
}

/**
 * Stretch has no native RFB mode (scaleViewport preserves aspect),
 * so the canvas is pinned to the container with CSS. RFB recomputes
 * its layout on desktop resizes, so this is re-applied then too.
 */
export function pinCanvasToContainer(
  screen: HTMLElement | null,
  pin: boolean,
): void {
  const canvas = screen?.querySelector("canvas");
  if (!canvas) return;
  if (pin) {
    canvas.style.setProperty("width", "100%", "important");
    canvas.style.setProperty("height", "100%", "important");
  } else {
    canvas.style.removeProperty("width");
    canvas.style.removeProperty("height");
  }
}
