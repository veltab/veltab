import { describe, expect, test } from "bun:test";
import type { Channel } from "@veltab/host";
import {
  captureProfileScreenshot,
  type ProfileScreenshotDeps,
} from "./profile-screenshot";

const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const jpegBase64 = Buffer.from(jpegBytes).toString("base64");

/** A channel answering bridge /op calls with a fixed envelope. */
function bridgeChannel(envelope: unknown): {
  channel: Channel;
  bodies: unknown[];
} {
  const bodies: unknown[] = [];
  const channel: Channel = {
    fetch: async (request) => {
      bodies.push(await request.json());
      return new Response(JSON.stringify(envelope), {
        headers: { "content-type": "application/json" },
      });
    },
    socket: async () => {
      throw new Error("fake channel has no socket");
    },
  };
  return { channel, bodies };
}

/** A channel with no WebSocket support: any CDP dial fails fast. */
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
    },
  };
}

describe("captureProfileScreenshot", () => {
  test("firefox captures through the bridge screenshot op", async () => {
    const { channel, bodies } = bridgeChannel({
      value: { imageBase64: jpegBase64, mimeType: "image/jpeg" },
    });
    const { deps, connects } = depsOf({
      running: true,
      ready: true,
      channel,
    });
    const bytes = await captureProfileScreenshot(deps, {
      id: "p1",
      engine: "firefox",
    });
    expect(bytes).toEqual(jpegBytes);
    expect(connects).toEqual([["fp-p1", "bridgeHttp"]]);
    expect(bodies).toEqual([{ op: "screenshot", args: {} }]);
  });

  test("firefox bridge failure yields null, not a bogus image", async () => {
    const { channel } = bridgeChannel({ error: "no page open" });
    const { deps } = depsOf({ running: true, ready: true, channel });
    const bytes = await captureProfileScreenshot(deps, {
      id: "p1",
      engine: "firefox",
    });
    expect(bytes).toBeNull();
  });

  test("firefox bridge value without image data yields null", async () => {
    const { channel } = bridgeChannel({ value: {} });
    const { deps } = depsOf({ running: true, ready: true, channel });
    const bytes = await captureProfileScreenshot(deps, {
      id: "p1",
      engine: "firefox",
    });
    expect(bytes).toBeNull();
  });

  test("chromium routes to the CDP channel, never the bridge", async () => {
    const { deps, connects } = depsOf({
      running: true,
      ready: true,
      channel: deadChannel(),
    });
    const bytes = await captureProfileScreenshot(deps, {
      id: "p2",
      engine: "chromium",
    });
    // The dead channel cannot serve CDP, so the capture fails to
    // null — what matters is the routing: cdp was dialed.
    expect(bytes).toBeNull();
    expect(connects).toEqual([["fp-p2", "cdp"]]);
  });

  test("stopped profile yields null without connecting", async () => {
    const { deps, connects } = depsOf({
      running: false,
      ready: false,
      channel: deadChannel(),
    });
    const bytes = await captureProfileScreenshot(deps, {
      id: "p1",
      engine: "firefox",
    });
    expect(bytes).toBeNull();
    expect(connects).toEqual([]);
  });
});
