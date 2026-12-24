/**
 * The one ProfileData implementation every runtime shares: a client
 * for the in-image profile-data sidecar (see @veltab/contract
 * guest.ts SIDECAR_ROUTES). Traffic goes through the runtime's
 * `Channel`, so the same client serves Docker port-forwarding and
 * Cloudflare `getTcpPort` alike. New runtimes do not reimplement
 * the data plane — they ship the sidecar and connect to it.
 */

import { PORTS } from "@veltab/contract";
import type {
  BrowserHost,
  Channel,
  DiskUsage,
  DownloadEntry,
  ExtensionEntry,
  ProfileData,
  Runtime,
} from "./ports";

interface SidecarOptions {
  /** Per-start secret; sent as x-snapshot-token on every call. */
  snapshotToken?: string;
}

export class SidecarError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SidecarError";
  }
}

/** Build a ProfileData client from an open sidecar channel. */
export function sidecarProfileData(
  channel: Channel,
  opts: SidecarOptions = {},
): ProfileData {
  const request = async (
    method: string,
    path: string,
    init?: { body?: Uint8Array; contentType?: string },
  ): Promise<Response> => {
    const headers = new Headers(
      init?.contentType ? { "content-type": init.contentType } : undefined,
    );
    if (opts.snapshotToken) headers.set("x-snapshot-token", opts.snapshotToken);
    const response = await channel.fetch(
      new Request(`http://sidecar${path}`, {
        method,
        headers,
        // Uint8Array is a valid fetch body at runtime; the DOM type
        // only admits ArrayBuffer views backed by ArrayBuffer.
        body: init?.body as unknown as BodyInit,
      }),
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new SidecarError(
        response.status,
        `sidecar ${method} ${path}: ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      );
    }
    return response;
  };

  return {
    async readAll() {
      return new Uint8Array(
        await (await request("GET", "/snapshot")).arrayBuffer(),
      );
    },
    async restore(data, restoreOpts) {
      const query = restoreOpts?.hold ? "?hold=1" : "";
      await request("POST", `/restore${query}`, {
        body: data,
        contentType: "application/gzip",
      });
    },
    async skipRestore() {
      await request("POST", "/skip");
    },
    async listExtensions() {
      const response = await request("GET", "/extensions");
      const body = (await response.json()) as {
        extensions?: ExtensionEntry[];
      };
      return body.extensions ?? [];
    },
    async installExtension(name, zip) {
      await request("POST", `/extension?name=${encodeURIComponent(name)}`, {
        body: zip,
        contentType: "application/zip",
      });
    },
    async removeExtension(name) {
      await request("DELETE", `/extension?name=${encodeURIComponent(name)}`);
    },
    async listDownloads() {
      const response = await request("GET", "/downloads");
      const body = (await response.json()) as { downloads?: DownloadEntry[] };
      return body.downloads ?? [];
    },
    async download(filename) {
      const response = await request(
        "GET",
        `/download?name=${encodeURIComponent(filename)}`,
      );
      return (await response.json()) as {
        filename: string;
        contentBase64: string;
      };
    },
    async upload(name, data) {
      await request("POST", `/upload?name=${encodeURIComponent(name)}`, {
        body: data,
        contentType: "application/octet-stream",
      });
    },
    async diskUsage() {
      const response = await request("GET", "/disk");
      return (await response.json()) as DiskUsage;
    },
    async cleanCache() {
      const response = await request("POST", "/clean-cache");
      return (await response.json()) as { ok: boolean; freedBytes?: number };
    },
    async logs() {
      return (await request("GET", "/logs")).text();
    },
  };
}

/** One authorized sidecar call outside the ProfileData surface. */
async function sidecarCall(
  channel: Channel,
  opts: SidecarOptions,
  method: string,
  path: string,
): Promise<Response> {
  const headers = new Headers();
  if (opts.snapshotToken) {
    headers.set("x-snapshot-token", opts.snapshotToken);
  }
  const response = await channel.fetch(
    new Request(`http://sidecar${path}`, { method, headers }),
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const suffix = detail ? `: ${detail.slice(0, 200)}` : "";
    throw new SidecarError(
      response.status,
      `sidecar ${method} ${path}: ${response.status}${suffix}`,
    );
  }
  return response;
}

/**
 * Fetch the sidecar's desktop screenshot (GET /screenshot): a JPEG
 * of the guest X display's root window — the frame the takeover
 * player streams, browser chrome and all. This is the capture the
 * console's profile preview serves; the per-engine page captures
 * (CDP / Playwright) frame only the page viewport and can never
 * match what opening the profile shows. With `thumb`, the sidecar
 * serves the same frame downscaled to 960px wide — the preview
 * variant card/rail thumbnails display. Throws SidecarError on a
 * non-200 response, like the ProfileData client above.
 */
export async function sidecarDesktopScreenshot(
  channel: Channel,
  opts: SidecarOptions & { thumb?: boolean } = {},
): Promise<Uint8Array> {
  const response = await sidecarCall(
    channel,
    opts,
    "GET",
    opts.thumb ? "/screenshot?thumb=1" : "/screenshot",
  );
  return new Uint8Array(await response.arrayBuffer());
}

/** The sidecar's frame version (GET /screenshot/version). */
export interface SidecarFrameVersion {
  /** Opaque version token; changes only when the frame changed. */
  version: string;
  /** Display size once the probe has seen the display, else null. */
  width: number | null;
  height: number | null;
}

/**
 * Read the sidecar's frame version: the change-driven preview's
 * cheap probe. The sidecar watches the display itself and advances
 * the version only on real frame changes, so callers poll this
 * tiny JSON and fetch screenshot bytes only when it moves. Throws
 * SidecarError on a non-200 response.
 */
export async function sidecarScreenshotVersion(
  channel: Channel,
  opts: SidecarOptions = {},
): Promise<SidecarFrameVersion> {
  const response = await sidecarCall(
    channel,
    opts,
    "GET",
    "/screenshot/version",
  );
  const body = (await response.json()) as Partial<SidecarFrameVersion>;
  if (typeof body.version !== "string") {
    throw new SidecarError(502, "sidecar GET /screenshot/version: no version");
  }
  return {
    version: body.version,
    width: typeof body.width === "number" ? body.width : null,
    height: typeof body.height === "number" ? body.height : null,
  };
}

/**
 * Force the sidecar's frame version to advance (POST
 * /screenshot/invalidate) — the lifecycle hook: after a start or
 * restart completes, the server invalidates so every console
 * refetches a fresh frame even if the new desktop happens to hash
 * like the old one. Returns the new version. Throws SidecarError
 * on a non-200 response.
 */
export async function sidecarInvalidateScreenshot(
  channel: Channel,
  opts: SidecarOptions = {},
): Promise<string> {
  const response = await sidecarCall(
    channel,
    opts,
    "POST",
    "/screenshot/invalidate",
  );
  const body = (await response.json()) as { version?: unknown };
  if (typeof body.version !== "string") {
    throw new SidecarError(
      502,
      "sidecar POST /screenshot/invalidate: no version",
    );
  }
  return body.version;
}

/**
 * Connect to an instance's sidecar and return its ProfileData
 * client. Callers invoke this per operation while the instance is
 * running; persistent runtimes use their stopped-data variant when
 * it is not.
 *
 * The sidecar bearer-checks every route but /health against the
 * per-start snapshot token, so a caller that does not pass one
 * explicitly gets it resolved from the runtime (the same fallback
 * BrowserService.dataAccess performs before host.data()) — an
 * explicit token always wins, and runtimes without
 * snapshotTokenOf keep the previous unauthenticated behavior.
 */
export async function connectSidecarData(
  runtime: Runtime,
  ref: string,
  opts: SidecarOptions = {},
): Promise<ProfileData> {
  const channel = await runtime.connect(ref, "sidecar");
  let snapshotToken = opts.snapshotToken;
  if (snapshotToken === undefined) {
    snapshotToken = await runtime.snapshotTokenOf?.(ref);
  }
  return sidecarProfileData(channel, { ...opts, snapshotToken });
}

/**
 * The standard `BrowserHost.data` implementation for sidecar-based
 * hosts (both shipped runtimes). Persistent runtimes wrap it to
 * fall back to volume access when the instance is stopped.
 */
export function sidecarHostData(
  runtime: Runtime,
): BrowserHost["data"] {
  return (ref, opts) => connectSidecarData(runtime, ref, opts);
}
