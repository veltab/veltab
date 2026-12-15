/**
 * Camera capture for the remote player (@veltab/console): the
 * local device camera is captured with getUserMedia, drawn to a
 * canvas, encoded as one JPEG per WebSocket binary message and
 * pushed over the gateway camera channel (session.cameraWsUrl).
 * The far end writes each frame into the browser's fake camera
 * device. Caps are contractual (spike report): 640x480 max,
 * 30 fps max, one frame per message — when encoding or sending
 * falls behind, frames are dropped, never queued.
 *
 * The class takes its browser APIs as injectable deps so the
 * start/stop and frame-gate behavior is unit-testable without a
 * DOM; production uses the real globals.
 */
import type { RemoteSession } from "./adapter";

export const CAMERA_MAX_WIDTH = 640;
export const CAMERA_MAX_HEIGHT = 480;
export const CAMERA_MAX_FPS = 30;
export const CAMERA_JPEG_QUALITY = 0.7;
/** Drop a frame instead of sending when the socket already holds
 * more unsent bytes than this — a slow uplink must not pile up
 * stale frames behind the live one. */
export const CAMERA_MAX_BUFFERED_BYTES = 256 * 1024;

const CAMERA_FRAME_INTERVAL_MS = Math.floor(1000 / CAMERA_MAX_FPS);

/** The toolbar toggle exists only when the session says the
 * profile enabled passthrough and issued a camera channel. */
export function cameraChannelVisible(session: RemoteSession): boolean {
  return (
    session.cameraPassthrough === true &&
    typeof session.cameraWsUrl === "string" &&
    session.cameraWsUrl.length > 0
  );
}

/** getUserMedia video constraints: at most 480p, at most 30 fps. */
export function cameraVideoConstraints(): MediaTrackConstraints {
  return {
    width: { max: CAMERA_MAX_WIDTH },
    height: { max: CAMERA_MAX_HEIGHT },
    frameRate: { max: CAMERA_MAX_FPS },
  };
}

/** Frame pacing gate: true when a frame may be sent at `nowMs`. */
export function cameraFrameDue(lastSentAtMs: number, nowMs: number): boolean {
  return nowMs - lastSentAtMs >= CAMERA_FRAME_INTERVAL_MS;
}

/** Fit a source size inside the 480p cap, preserving aspect. */
export function cameraFrameSize(
  sourceWidth: number,
  sourceHeight: number,
): { width: number; height: number } {
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    return { width: CAMERA_MAX_WIDTH, height: CAMERA_MAX_HEIGHT };
  }
  const scale = Math.min(
    1,
    CAMERA_MAX_WIDTH / sourceWidth,
    CAMERA_MAX_HEIGHT / sourceHeight,
  );
  return {
    width: Math.max(2, Math.floor((sourceWidth * scale) / 2) * 2),
    height: Math.max(2, Math.floor((sourceHeight * scale) / 2) * 2),
  };
}

interface CameraTrackLike {
  stop(): void;
}
interface CameraStreamLike {
  getTracks(): CameraTrackLike[];
}
interface CameraVideoLike {
  srcObject: unknown;
  videoWidth: number;
  videoHeight: number;
  play(): Promise<void>;
}
interface CameraContextLike {
  fillStyle: string;
  drawImage(
    source: unknown,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  fillRect(x: number, y: number, width: number, height: number): void;
}
interface CameraCanvasLike {
  width: number;
  height: number;
  getContext(kind: "2d"): CameraContextLike | null;
  toBlob(
    callback: (blob: Blob | null) => void,
    type: string,
    quality: number,
  ): void;
}
interface CameraSocketLike {
  readyState: number;
  bufferedAmount: number;
  send(data: Blob): void;
  close(): void;
}

export interface CameraCaptureDeps {
  getUserMedia: (
    constraints: MediaStreamConstraints,
  ) => Promise<CameraStreamLike>;
  createVideo: () => CameraVideoLike;
  createCanvas: () => CameraCanvasLike;
  createSocket: (url: string) => CameraSocketLike;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

const SOCKET_OPEN = 1;

function browserDeps(): CameraCaptureDeps {
  return {
    getUserMedia: (constraints) =>
      navigator.mediaDevices.getUserMedia(constraints),
    createVideo: () => document.createElement("video"),
    createCanvas: () =>
      document.createElement("canvas") as unknown as CameraCanvasLike,
    createSocket: (url) => new WebSocket(url),
  };
}

/**
 * One capture session: start() acquires the camera and opens the
 * channel; stop() optionally pushes one black frame (so the far
 * end freezes on black instead of the last live frame) and tears
 * everything down. start() rejects when the camera is denied or
 * missing — the caller shows the one-line hint.
 */
export class CameraCapture {
  private readonly deps: CameraCaptureDeps;
  private stream: CameraStreamLike | null = null;
  private video: CameraVideoLike | null = null;
  private canvas: CameraCanvasLike | null = null;
  private socket: CameraSocketLike | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSentAtMs = 0;
  private encoding = false;
  private running = false;

  constructor(deps: Partial<CameraCaptureDeps> = {}) {
    this.deps = { ...browserDeps(), ...deps };
  }

  get active(): boolean {
    return this.running;
  }

  async start(channelUrl: string): Promise<void> {
    if (this.running) return;
    const stream = await this.deps.getUserMedia({
      video: cameraVideoConstraints(),
      audio: false,
    });
    const socket = this.deps.createSocket(channelUrl);
    const video = this.deps.createVideo();
    video.srcObject = stream;
    await video.play();
    this.stream = stream;
    this.socket = socket;
    this.video = video;
    this.canvas = this.deps.createCanvas();
    this.lastSentAtMs = 0;
    this.running = true;
    this.schedule(0);
  }

  stop(sendBlackFrame = true): void {
    if (!this.running) return;
    this.running = false;
    if (this.timer !== null) {
      (this.deps.clearTimer ?? clearTimeout)(this.timer);
      this.timer = null;
    }
    const socket = this.socket;
    const canvas = this.canvas;
    const context = canvas?.getContext("2d");
    if (sendBlackFrame && socket && canvas && context) {
      // One black frame before closing: the far end freezes on
      // black rather than the last live frame. A fresh canvas
      // context fills black by default, so a bare fillRect is
      // the black frame. send() queues ahead of the close frame,
      // so it is delivered first.
      context.fillRect(0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (blob && socket.readyState === SOCKET_OPEN) {
            try {
              socket.send(blob);
            } catch {
              // Channel already gone; closing anyway.
            }
          }
          try {
            socket.close();
          } catch {
            // Already closed.
          }
        },
        "image/jpeg",
        CAMERA_JPEG_QUALITY,
      );
    } else {
      try {
        socket?.close();
      } catch {
        // Already closed.
      }
    }
    for (const track of this.stream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        // Track already ended.
      }
    }
    this.stream = null;
    this.video = null;
    this.canvas = null;
    this.socket = null;
  }

  private schedule(ms: number): void {
    if (!this.running) return;
    this.timer = (this.deps.setTimer ?? setTimeout)(() => {
      this.timer = null;
      this.tick();
    }, ms) as ReturnType<typeof setTimeout>;
  }

  private tick(): void {
    if (!this.running) return;
    const socket = this.socket;
    const video = this.video;
    const canvas = this.canvas;
    if (!socket || !video || !canvas) return;
    const now = (this.deps.now ?? Date.now)();
    if (
      socket.readyState !== SOCKET_OPEN ||
      socket.bufferedAmount > CAMERA_MAX_BUFFERED_BYTES ||
      this.encoding ||
      !cameraFrameDue(this.lastSentAtMs, now)
    ) {
      // Not ready / behind: drop this frame, re-check shortly.
      this.schedule(10);
      return;
    }
    const context = canvas.getContext("2d");
    if (!context) {
      this.schedule(10);
      return;
    }
    const size = cameraFrameSize(video.videoWidth, video.videoHeight);
    canvas.width = size.width;
    canvas.height = size.height;
    context.drawImage(video, 0, 0, size.width, size.height);
    this.encoding = true;
    canvas.toBlob(
      (blob) => {
        this.encoding = false;
        if (!this.running) return;
        if (blob && socket.readyState === SOCKET_OPEN) {
          try {
            socket.send(blob);
            this.lastSentAtMs = (this.deps.now ?? Date.now)();
          } catch {
            // Channel died mid-send; next tick re-checks state.
          }
        }
        this.schedule(0);
      },
      "image/jpeg",
      CAMERA_JPEG_QUALITY,
    );
  }
}
