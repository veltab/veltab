/**
 * Profile screenshot capture for the local server, backing the
 * gateway's `GET /v1/profiles/:id/screenshot` dependency.
 *
 * Chromium profiles are captured over CDP. Firefox profiles expose
 * no CDP endpoint, so they are captured through the in-container
 * automation bridge's screenshot op (the bridgeHttp channel)
 * instead. Returns null when the profile is not running/ready or
 * the capture fails — the gateway maps null to 412
 * PROFILE_NOT_RUNNING, so a stopped profile still 412s and only a
 * live capture produces bytes.
 */

import type { ProfileRecord, ProfileStatus } from "@veltab/browser";
import type { ServiceName } from "@veltab/contract";
import { BridgeClient, cdpDialPage, type Channel } from "@veltab/host";

export interface ProfileScreenshotDeps {
  status(id: string): Promise<Pick<ProfileStatus, "running" | "ready">>;
  connect(ref: string, service: ServiceName): Promise<Channel>;
}

/** The fields of a profile record the capture routing reads. */
export type ScreenshotRecord = Pick<ProfileRecord, "id" | "engine">;

export async function captureProfileScreenshot(
  deps: ProfileScreenshotDeps,
  record: ScreenshotRecord,
): Promise<Uint8Array | null> {
  const status = await deps.status(record.id);
  if (!status.running || !status.ready) return null;
  try {
    if (record.engine === "firefox") {
      const channel = await deps.connect(`fp-${record.id}`, "bridgeHttp");
      const value = await new BridgeClient(channel).op("screenshot");
      const imageBase64 = (value as { imageBase64?: unknown } | null)
        ?.imageBase64;
      if (typeof imageBase64 !== "string" || imageBase64 === "") {
        return null;
      }
      return new Uint8Array(Buffer.from(imageBase64, "base64"));
    }
    const channel = await deps.connect(`fp-${record.id}`, "cdp");
    const session = await cdpDialPage(channel);
    try {
      return await session.screenshot();
    } finally {
      session.close();
    }
  } catch {
    return null;
  }
}
