/**
 * ProfileData over the sidecar channel (connectSidecarData).
 *
 * The fake channel below enforces the real sidecar's auth model:
 * every route except /health 401s unless the request carries the
 * per-start token as x-snapshot-token (image/browser/sidecar.mjs).
 * Regression coverage for the selfcheck defect where the data
 * item reported "sidecar unreachable" against a healthy sidecar:
 * connectSidecarData never fell back to the runtime's own token
 * source (Runtime.snapshotTokenOf), so a caller that did not pass
 * the token explicitly sent /disk unauthenticated and got a 401
 * SidecarError — the resolution BrowserService.dataAccess has
 * always performed before calling host.data().
 */
import { describe, expect, test } from "bun:test";
import {
  connectSidecarData,
  sidecarDesktopScreenshot,
  sidecarInvalidateScreenshot,
  sidecarScreenshotVersion,
  SidecarError,
} from "../src/sidecar-data";
import type { Channel, Runtime } from "../src/ports";

const TOKEN = "per-start-token";

/** A channel that behaves like the real sidecar's data plane. */
function sidecarChannel(seen: Request[]): Channel {
  return {
    async fetch(request: Request): Promise<Response> {
      seen.push(request);
      const url = new URL(request.url);
      if (request.headers.get("x-snapshot-token") !== TOKEN) {
        return new Response("unauthorized", { status: 401 });
      }
      if (url.pathname === "/disk") {
        return Response.json({ totalMb: 512, cacheMb: 64 });
      }
      return new Response("not found", { status: 404 });
    },
    async socket(): Promise<never> {
      throw new Error("no socket on the data channel");
    },
  };
}

function fakeRuntime(
  channel: Channel,
  snapshotTokenOf?: Runtime["snapshotTokenOf"],
): Runtime {
  return {
    async connect() {
      return channel;
    },
    ...(snapshotTokenOf ? { snapshotTokenOf } : {}),
  } as unknown as Runtime;
}

describe("connectSidecarData", () => {
  test("resolves the token from the runtime when none is passed", async () => {
    const seen: Request[] = [];
    const runtime = fakeRuntime(sidecarChannel(seen), async () => TOKEN);
    const data = await connectSidecarData(runtime, "fp-pr_1");
    await expect(data.diskUsage()).resolves.toEqual({
      totalMb: 512,
      cacheMb: 64,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers.get("x-snapshot-token")).toBe(TOKEN);
  });

  test("an explicit token wins over the runtime's", async () => {
    const seen: Request[] = [];
    const runtime = fakeRuntime(
      sidecarChannel(seen),
      async () => "stale-token",
    );
    const data = await connectSidecarData(runtime, "fp-pr_1", {
      snapshotToken: TOKEN,
    });
    await expect(data.diskUsage()).resolves.toEqual({
      totalMb: 512,
      cacheMb: 64,
    });
    expect(seen[0]!.headers.get("x-snapshot-token")).toBe(TOKEN);
  });

  test("surfaces the sidecar's 401 as an op error when no token exists", async () => {
    const runtime = fakeRuntime(sidecarChannel([]));
    const data = await connectSidecarData(runtime, "fp-pr_1");
    const error = await data.diskUsage().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SidecarError);
    expect((error as SidecarError).status).toBe(401);
    expect((error as Error).message).toContain("sidecar GET /disk: 401");
  });

  test("a dead channel propagates the transport error untouched", async () => {
    const channel: Channel = {
      async fetch(): Promise<Response> {
        throw new Error("connect ECONNREFUSED");
      },
      async socket(): Promise<never> {
        throw new Error("no socket on the data channel");
      },
    };
    const runtime = fakeRuntime(channel, async () => TOKEN);
    const data = await connectSidecarData(runtime, "fp-pr_1");
    await expect(data.diskUsage()).rejects.toThrow("connect ECONNREFUSED");
  });
});

describe("sidecarDesktopScreenshot", () => {
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 8, 9]);

  function screenshotChannel(seen: Request[]): Channel {
    return {
      async fetch(request: Request): Promise<Response> {
        seen.push(request);
        if (request.headers.get("x-snapshot-token") !== TOKEN) {
          return new Response("unauthorized", { status: 401 });
        }
        if (new URL(request.url).pathname === "/screenshot") {
          return new Response(jpegBytes, {
            headers: { "content-type": "image/jpeg" },
          });
        }
        return new Response("not found", { status: 404 });
      },
      async socket(): Promise<never> {
        throw new Error("no socket on the data channel");
      },
    };
  }

  test("fetches the desktop JPEG with the token header", async () => {
    const seen: Request[] = [];
    const bytes = await sidecarDesktopScreenshot(screenshotChannel(seen), {
      snapshotToken: TOKEN,
    });
    expect(bytes).toEqual(jpegBytes);
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0]!.url).pathname).toBe("/screenshot");
    expect(seen[0]!.headers.get("x-snapshot-token")).toBe(TOKEN);
  });

  test("surfaces the sidecar's 401 as a SidecarError without a token", async () => {
    const error = await sidecarDesktopScreenshot(
      screenshotChannel([]),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SidecarError);
    expect((error as SidecarError).status).toBe(401);
    expect((error as Error).message).toContain(
      "sidecar GET /screenshot: 401",
    );
  });

  test("thumb variant asks the sidecar for the downscaled frame", async () => {
    const seen: Request[] = [];
    const bytes = await sidecarDesktopScreenshot(screenshotChannel(seen), {
      snapshotToken: TOKEN,
      thumb: true,
    });
    expect(bytes).toEqual(jpegBytes);
    const url = new URL(seen[0]!.url);
    expect(url.pathname).toBe("/screenshot");
    expect(url.searchParams.get("thumb")).toBe("1");
  });
});

describe("sidecar frame version", () => {
  function frameChannel(seen: Request[]): Channel {
    return {
      async fetch(request: Request): Promise<Response> {
        seen.push(request);
        if (request.headers.get("x-snapshot-token") !== TOKEN) {
          return new Response("unauthorized", { status: 401 });
        }
        const url = new URL(request.url);
        if (url.pathname === "/screenshot/version") {
          return Response.json({
            version: "boot42.7",
            width: 1920,
            height: 1080,
          });
        }
        if (url.pathname === "/screenshot/invalidate") {
          return Response.json({ version: "boot42.8" });
        }
        return new Response("not found", { status: 404 });
      },
      async socket(): Promise<never> {
        throw new Error("no socket on the data channel");
      },
    };
  }

  test("reads the version + geometry with the token header", async () => {
    const seen: Request[] = [];
    const frame = await sidecarScreenshotVersion(frameChannel(seen), {
      snapshotToken: TOKEN,
    });
    expect(frame).toEqual({ version: "boot42.7", width: 1920, height: 1080 });
    expect(new URL(seen[0]!.url).pathname).toBe("/screenshot/version");
    expect(seen[0]!.headers.get("x-snapshot-token")).toBe(TOKEN);
  });

  test("invalidate posts and returns the new version", async () => {
    const seen: Request[] = [];
    const version = await sidecarInvalidateScreenshot(frameChannel(seen), {
      snapshotToken: TOKEN,
    });
    expect(version).toBe("boot42.8");
    expect(seen[0]!.method).toBe("POST");
    expect(new URL(seen[0]!.url).pathname).toBe("/screenshot/invalidate");
  });

  test("surfaces the sidecar's 401 as a SidecarError without a token", async () => {
    const error = await sidecarScreenshotVersion(frameChannel([])).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SidecarError);
    expect((error as SidecarError).status).toBe(401);
  });
});
