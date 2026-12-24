/**
 * Profile screenshot capture for the local server, backing the
 * gateway's `GET /v1/profiles/:id/screenshot` dependency.
 *
 * The capture is the guest DESKTOP — the X display's root window,
 * served by the in-image sidecar's GET /screenshot — for both
 * engines: the same frame the takeover player streams. The
 * previous per-engine captures framed only the page viewport
 * (CDP Page.captureScreenshot for Chromium, the bridge's
 * Playwright screenshot for Firefox), so the console preview
 * could never match what opening the profile shows: no browser
 * chrome, no desktop, and a viewport aspect the card then
 * cropped to 16:9. Returns null when the profile is not
 * running/ready or the capture fails — the gateway maps null to
 * 412 PROFILE_NOT_RUNNING, so a stopped profile still 412s and
 * only a live capture produces bytes.
 */

import type { ProfileRecord, ProfileStatus } from "@veltab/browser";
import { sidecarDesktopScreenshot, type Channel } from "@veltab/host";

export interface ProfileScreenshotDeps {
  status(id: string): Promise<Pick<ProfileStatus, "running" | "ready">>;
  connect(ref: string, service: "sidecar"): Promise<Channel>;
  /** Per-start sidecar token source (the runtime's, when it has one). */
  snapshotTokenOf?(
    ref: string,
  ): Promise<string | undefined> | string | undefined;
}

/** The fields of a profile record the capture routing reads. */
export type ScreenshotRecord = Pick<ProfileRecord, "id">;

export async function captureProfileScreenshot(
  deps: ProfileScreenshotDeps,
  record: ScreenshotRecord,
): Promise<Uint8Array | null> {
  const status = await deps.status(record.id);
  if (!status.running || !status.ready) return null;
  try {
    const ref = `fp-${record.id}`;
    const channel = await deps.connect(ref, "sidecar");
    const snapshotToken = await deps.snapshotTokenOf?.(ref);
    return await sidecarDesktopScreenshot(channel, { snapshotToken });
  } catch {
    return null;
  }
}
