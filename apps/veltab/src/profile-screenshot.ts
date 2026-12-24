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
 *
 * Previews are change-driven, not clock-driven: the sidecar
 * probes the display itself and advances a frame version only
 * when the desktop actually changed. `profileScreenshotVersion`
 * exposes that version (the gateway serves it as a tiny JSON and
 * as the screenshot ETag), `captureProfileThumb` fetches the
 * downscaled variant the cards display, and
 * `invalidateProfileScreenshot` is the lifecycle hook — after a
 * start/restart completes, the server forces the version forward
 * so consoles refetch even when the new desktop hashes like the
 * old one.
 */

import type { ProfileRecord, ProfileStatus } from "@veltab/browser";
import {
  sidecarDesktopScreenshot,
  sidecarInvalidateScreenshot,
  sidecarScreenshotVersion,
  type Channel,
} from "@veltab/host";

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

/** Open the profile's sidecar channel + token, or null when the
 * profile is not running/ready. Capture failures also read as
 * null at the call sites (the gateway's 412 contract). */
async function sidecarSession(
  deps: ProfileScreenshotDeps,
  record: ScreenshotRecord,
): Promise<{ channel: Channel; snapshotToken?: string } | null> {
  const status = await deps.status(record.id);
  if (!status.running || !status.ready) return null;
  const ref = `fp-${record.id}`;
  const channel = await deps.connect(ref, "sidecar");
  const snapshotToken = await deps.snapshotTokenOf?.(ref);
  return { channel, snapshotToken };
}

export async function captureProfileScreenshot(
  deps: ProfileScreenshotDeps,
  record: ScreenshotRecord,
): Promise<Uint8Array | null> {
  try {
    const session = await sidecarSession(deps, record);
    if (!session) return null;
    return await sidecarDesktopScreenshot(session.channel, {
      snapshotToken: session.snapshotToken,
    });
  } catch {
    return null;
  }
}

/** The preview variant: the desktop frame downscaled in-guest. */
export async function captureProfileThumb(
  deps: ProfileScreenshotDeps,
  record: ScreenshotRecord,
): Promise<Uint8Array | null> {
  try {
    const session = await sidecarSession(deps, record);
    if (!session) return null;
    return await sidecarDesktopScreenshot(session.channel, {
      snapshotToken: session.snapshotToken,
      thumb: true,
    });
  } catch {
    return null;
  }
}

/** The sidecar's current frame version, or null when the profile
 * is not running/ready or the probe is unreachable. */
export async function profileScreenshotVersion(
  deps: ProfileScreenshotDeps,
  record: ScreenshotRecord,
): Promise<string | null> {
  try {
    const session = await sidecarSession(deps, record);
    if (!session) return null;
    const frame = await sidecarScreenshotVersion(session.channel, {
      snapshotToken: session.snapshotToken,
    });
    return frame.version;
  } catch {
    return null;
  }
}

/**
 * Force the profile's frame version forward after a lifecycle
 * transition. Best-effort by design: returns false (never throws)
 * when the profile is not up or the sidecar does not answer, so
 * the caller can retry while the instance finishes starting.
 */
export async function invalidateProfileScreenshot(
  deps: ProfileScreenshotDeps,
  record: ScreenshotRecord,
): Promise<boolean> {
  try {
    const session = await sidecarSession(deps, record);
    if (!session) return false;
    await sidecarInvalidateScreenshot(session.channel, {
      snapshotToken: session.snapshotToken,
    });
    return true;
  } catch {
    return false;
  }
}
