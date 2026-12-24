import { describe, expect, test } from "bun:test";
import type { Channel } from "@veltab/host";
import {
  captureProfileScreenshot,
  captureProfileThumb,
  invalidateProfileScreenshot,
  profileScreenshotVersion,
  type ProfileScreenshotDeps,
} from "./profile-screenshot";

const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const thumbBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]);
const TOKEN = "per-start-token";

/**
 * A channel behaving like the real sidecar's data plane: every
 * route 401s unless the request carries the per-start token as
 * x-snapshot-token; GET /screenshot serves the desktop JPEG (the
 * thumb variant when asked), /screenshot/version the frame
 * version, /screenshot/invalidate accepts the lifecycle bump.
 */
function sidecarChannel(seen: Request[]): Channel {
  return {
    fetch: async (request) => {
      seen.push(request);
      if (request.headers.get("x-snapshot-token") !== TOKEN) {
        return new Response("unauthorized", { status: 401 });
      }
      const url = new URL(request.url);
      if (url.pathname === "/screenshot") {
        return new Response(
          url.searchParams.get("thumb") === "1" ? thumbBytes : jpegBytes,
          { headers: { "content-type": "image/jpeg" } },
        );
      }
      if (url.pathname === "/screenshot/version") {
        return Response.json({ version: "boot42.7", width: 1920, height: 1080 });
      }
      if (url.pathname === "/screenshot/invalidate") {
        return Response.json({ version: "boot42.8" });
      }
      return new Response("not found", { status: 404 });
    },
    socket: async () => {
      throw new Error("fake channel has no socket");
    },
  };
}

/** A channel whose fetch always fails (container unreachable). */
function deadChannel(): Channel {
  return {
    fetch: async () => {
      throw new Error("fake channel has no fetch");
    },
    socket: async () => {
      throw new Error("fake channel has no socket");
    },
  };
}

function depsOf(options: {
  running: boolean;
  ready: boolean;
  channel: Channel;
  withToken?: boolean;
}): { deps: ProfileScreenshotDeps; connects: [string, string][] } {
  const connects: [string, string][] = [];
  return {
    connects,
    deps: {
      status: async () => ({
        running: options.running,
        ready: options.ready,
      }),
      connect: async (ref, service) => {
        connects.push([ref, service]);
        return options.channel;
      },
      ...(options.withToken === false
        ? {}
        : { snapshotTokenOf: async () => TOKEN }),
    },
  };
}

describe("captureProfileScreenshot", () => {
  test("both engines capture the desktop through the sidecar", async () => {
    for (const id of ["p1", "p2"]) {
      const seen: Request[] = [];
      const { deps, connects } = depsOf({
        running: true,
        ready: true,
        channel: sidecarChannel(seen),
      });
      const bytes = await captureProfileScreenshot(deps, { id });
      expect(bytes).toEqual(jpegBytes);
      expect(connects).toEqual([[`fp-${id}`, "sidecar"]]);
      expect(seen).toHaveLength(1);
      expect(new URL(seen[0]!.url).pathname).toBe("/screenshot");
      expect(seen[0]!.headers.get("x-snapshot-token")).toBe(TOKEN);
    }
  });

  test("sidecar rejection (bad token) yields null, not a bogus image", async () => {
    const seen: Request[] = [];
    const { deps } = depsOf({
      running: true,
      ready: true,
      channel: sidecarChannel(seen),
      withToken: false,
    });
    const bytes = await captureProfileScreenshot(deps, { id: "p1" });
    expect(bytes).toBeNull();
  });

  test("unreachable sidecar yields null", async () => {
    const { deps } = depsOf({
      running: true,
      ready: true,
      channel: deadChannel(),
    });
    const bytes = await captureProfileScreenshot(deps, { id: "p1" });
    expect(bytes).toBeNull();
  });

  test("stopped profile yields null without connecting", async () => {
    const { deps, connects } = depsOf({
      running: false,
      ready: false,
      channel: deadChannel(),
    });
    const bytes = await captureProfileScreenshot(deps, { id: "p1" });
    expect(bytes).toBeNull();
    expect(connects).toEqual([]);
  });

  test("running but not ready yields null without connecting", async () => {
    const { deps, connects } = depsOf({
      running: true,
      ready: false,
      channel: deadChannel(),
    });
    const bytes = await captureProfileScreenshot(deps, { id: "p1" });
    expect(bytes).toBeNull();
    expect(connects).toEqual([]);
  });
});

describe("change-driven preview plumbing", () => {
  test("thumb capture asks the sidecar for the downscaled variant", async () => {
    const seen: Request[] = [];
    const { deps } = depsOf({
      running: true,
      ready: true,
      channel: sidecarChannel(seen),
    });
    const bytes = await captureProfileThumb(deps, { id: "p1" });
    expect(bytes).toEqual(thumbBytes);
    const url = new URL(seen[0]!.url);
    expect(url.pathname).toBe("/screenshot");
    expect(url.searchParams.get("thumb")).toBe("1");
  });

  test("version reads the sidecar frame version with the token", async () => {
    const seen: Request[] = [];
    const { deps } = depsOf({
      running: true,
      ready: true,
      channel: sidecarChannel(seen),
    });
    const version = await profileScreenshotVersion(deps, { id: "p1" });
    expect(version).toBe("boot42.7");
    expect(new URL(seen[0]!.url).pathname).toBe("/screenshot/version");
    expect(seen[0]!.headers.get("x-snapshot-token")).toBe(TOKEN);
  });

  test("version is null for a stopped profile without connecting", async () => {
    const { deps, connects } = depsOf({
      running: false,
      ready: false,
      channel: deadChannel(),
    });
    const version = await profileScreenshotVersion(deps, { id: "p1" });
    expect(version).toBeNull();
    expect(connects).toEqual([]);
  });

  test("version is null when the sidecar rejects the token", async () => {
    const { deps } = depsOf({
      running: true,
      ready: true,
      channel: sidecarChannel([]),
      withToken: false,
    });
    const version = await profileScreenshotVersion(deps, { id: "p1" });
    expect(version).toBeNull();
  });

  test("invalidate posts to the sidecar and reports success", async () => {
    const seen: Request[] = [];
    const { deps } = depsOf({
      running: true,
      ready: true,
      channel: sidecarChannel(seen),
    });
    const ok = await invalidateProfileScreenshot(deps, { id: "p1" });
    expect(ok).toBe(true);
    expect(seen[0]!.method).toBe("POST");
    expect(new URL(seen[0]!.url).pathname).toBe("/screenshot/invalidate");
  });

  test("invalidate is a quiet false when the sidecar is unreachable", async () => {
    const { deps } = depsOf({
      running: true,
      ready: true,
      channel: deadChannel(),
    });
    const ok = await invalidateProfileScreenshot(deps, { id: "p1" });
    expect(ok).toBe(false);
  });
});
