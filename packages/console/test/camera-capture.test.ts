import { describe, expect, test } from "bun:test";
import {
  CameraCapture,
  cameraChannelVisible,
  cameraFrameDue,
  cameraFrameSize,
  cameraVideoConstraints,
  CAMERA_MAX_FPS,
  CAMERA_MAX_HEIGHT,
  CAMERA_MAX_WIDTH,
} from "../src/camera-capture";
import type { RemoteSession } from "../src/adapter";

const session = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  wsUrl: "ws://host/takeover/p1/websockify?token=<redacted>",
  pageUrl: "/takeover/p1/vnc.html",
  mode: "watch",
  ...over,
});

describe("camera channel visibility", () => {
  test("visible only when the profile enabled it and a channel was issued", () => {
    expect(
      cameraChannelVisible(
        session({
          cameraPassthrough: true,
          cameraWsUrl: "ws://host/takeover/p1/camera?token=<redacted>",
        }),
      ),
    ).toBe(true);
    expect(cameraChannelVisible(session({ cameraPassthrough: true }))).toBe(
      false,
    );
    expect(
      cameraChannelVisible(
        session({ cameraWsUrl: "ws://host/takeover/p1/camera?token=<redacted>" }),
      ),
    ).toBe(false);
    expect(cameraChannelVisible(session())).toBe(false);
  });
});

describe("camera capture caps", () => {
  test("constraints cap at 480p / 30fps", () => {
    const video = cameraVideoConstraints();
    expect(video).toEqual({
      width: { max: CAMERA_MAX_WIDTH },
      height: { max: CAMERA_MAX_HEIGHT },
      frameRate: { max: CAMERA_MAX_FPS },
    });
    expect(CAMERA_MAX_WIDTH).toBe(640);
    expect(CAMERA_MAX_HEIGHT).toBe(480);
    expect(CAMERA_MAX_FPS).toBe(30);
  });

  test("frame size fits inside the cap and keeps aspect", () => {
    expect(cameraFrameSize(640, 480)).toEqual({ width: 640, height: 480 });
    expect(cameraFrameSize(1280, 720)).toEqual({ width: 640, height: 360 });
    expect(cameraFrameSize(320, 240)).toEqual({ width: 320, height: 240 });
    expect(cameraFrameSize(0, 0)).toEqual({ width: 640, height: 480 });
  });

  test("frame gate enforces the fps cap", () => {
    expect(cameraFrameDue(0, 32)).toBe(false);
    expect(cameraFrameDue(0, 33)).toBe(true);
    expect(cameraFrameDue(1000, 1033)).toBe(true);
  });
});

/** Minimal fake capture rig: one video track, an open socket, a
 * canvas whose toBlob calls back synchronously. */
function fakeRig() {
  const sent: Blob[] = [];
  let stopped = 0;
  let closed = 0;
  let now = 1000;
  const timers: { fn: () => void; ms: number }[] = [];
  const capture = new CameraCapture({
    getUserMedia: async (constraints) => {
      expect(constraints.audio).toBe(false);
      return {
        getTracks: () => [
          {
            stop: () => {
              stopped += 1;
            },
          },
        ],
      };
    },
    createVideo: () => ({
      srcObject: null,
      videoWidth: 640,
      videoHeight: 480,
      play: async () => {},
    }),
    createCanvas: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: "",
        drawImage: () => {},
        fillRect: () => {},
      }),
      toBlob: (cb: (blob: Blob | null) => void) => {
        cb(new Blob(["jpeg"], { type: "image/jpeg" }));
      },
    }),
    createSocket: () => ({
      readyState: 1,
      bufferedAmount: 0,
      send: (data: Blob) => {
        sent.push(data);
      },
      close: () => {
        closed += 1;
      },
    }),
    now: () => now,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => {},
  });
  return {
    capture,
    sent,
    timers,
    stats: () => ({ stopped, closed }),
    advance: (ms: number) => {
      now += ms;
    },
    runNextTimer: () => {
      const timer = timers.shift();
      timer?.fn();
    },
  };
}

describe("CameraCapture", () => {
  test("start sends paced frames; stop sends nothing more, closes, stops tracks", async () => {
    const rig = fakeRig();
    await rig.capture.start("ws://host/camera");
    expect(rig.capture.active).toBe(true);
    // First tick is due immediately (lastSentAtMs starts at 0).
    rig.runNextTimer();
    expect(rig.sent.length).toBe(1);
    // Next tick inside the frame interval sends nothing new
    // until the clock advances past the pacing gate: the tick
    // after a send is scheduled right away but re-checks.
    rig.advance(33);
    rig.runNextTimer();
    expect(rig.sent.length).toBe(2);
    rig.capture.stop();
    expect(rig.capture.active).toBe(false);
    // Slot semantics: no final frame — the far end freezes on
    // the last frame it received. Socket close + track stop only.
    expect(rig.sent.length).toBe(2);
    expect(rig.stats()).toEqual({ stopped: 1, closed: 1 });
  });

  test("start rejects when the camera is denied", async () => {
    const capture = new CameraCapture({
      getUserMedia: async () => {
        throw new Error("denied");
      },
    });
    await expect(capture.start("ws://host/camera")).rejects.toThrow("denied");
    expect(capture.active).toBe(false);
  });
});
