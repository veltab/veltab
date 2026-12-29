/**
 * RemotePlayer (@veltab/console): Veltab's own player shell
 * around the KasmVNC web client. KasmVNC broke from the RFB
 * spec, so the stock noVNC core can no longer drive the stream;
 * instead the Kasm client page (adapter.remoteSession().pageUrl,
 * served by the gateway over the token-scoped takeover route)
 * is framed inside the shell, with its own control bar hidden
 * (the client hides it when `show_control_bar` is absent from
 * the URL) and its seams driven by the shell: URL settings at
 * load, postMessage for live quality/resize/clipboard, and
 * client -> parent messages for connection state and clipboard.
 *
 * The shell owns: status bar, control-lease countdown, viewer
 * count, quality presets, scaling, fullscreen, clipboard paste,
 * backoff auto-reconnect with a manual retry, and a 15s connect
 * timeout that feeds the same reconnect loop. The reconnect
 * never settles while the player is mounted (ADR-0042): frame
 * remounts retry the same session first, every
 * MAX_RECONNECT_ATTEMPTS failures the host re-issues a fresh
 * session, and the status stays "reconnecting" — a transient,
 * not a dead end — until the stream is back. In watch mode a 20s lease
 * "watch" heartbeat registers this viewer with the server under
 * a per-instance watcher id (drives the viewer count; Cloud
 * meters watch minutes per watcher from the same heartbeat).
 *
 * Two reconnect layers, kept apart (ADR-0057): the framed
 * client's own auto-reconnect runs first, and while it owns
 * recovery the shell shows only a small non-covering hint —
 * the opaque "Reconnecting" mask is reserved for shell-owned
 * recovery (client retries exhausted, or a drop that never
 * entered them), when the frame underneath is being remounted
 * or re-issued. Disconnect episodes are also reported to the
 * profile's operation stream (streamDisconnect when an
 * established stream drops, streamRecovered when it is back,
 * naming the side that recovered it), best-effort through
 * adapter.recordStreamEvent: a stream drop used to leave no
 * server-side trace anywhere.
 *
 * Server-side enforcement is unchanged in spirit and stronger
 * in mechanism: watch sessions are proxied to the read-only
 * Kasm user (the server drops their input), and a smooth-tier
 * session runs with client override disabled on the Kasm
 * server, so the shell's clear preset can never exceed the
 * server cap — the clear option is locked in the UI whenever
 * the session is not clear-entitled.
 *
 * Mode switches (watch <-> control) are double-buffered: the
 * requested session loads in a hidden second frame underneath
 * the live one and swaps in only once it has painted real
 * content — the connect report arms a content gate that
 * samples the pending frame's canvas, because the report
 * fires at handshake time, seconds before the first frame
 * lands — and the old frame is unloaded only after the swap,
 * so the picture never goes away behind the connecting mask.
 * The swap decisions are the pure state machine in
 * remote-player-logic (sessionRequestDecision /
 * frameReportDecision / contentGateDecision); a pending
 * frame that cannot connect is retried, then discarded, and
 * the live frame is never touched by a failed switch.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import {
  ClipboardPaste,
  Eye,
  Gauge,
  Hand,
  Loader2,
  Lock,
  Maximize,
  Minimize,
  RefreshCw,
  Scaling,
  Unplug,
  Users,
  Video,
  VideoOff,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  BrowserAdapter,
  RemoteSession,
  StreamEventInput,
} from "./adapter";
import { CameraCapture, cameraChannelVisible } from "./camera-capture";
import { messages, type Locale } from "./i18n/index";
import { useUpgradeGate } from "./upgrade-gate";

import {
  buildKasmEmbedUrl,
  canvasSampleHasContent,
  clearEntitled,
  clipboardRequestAnswer,
  connectingMaskVisible,
  CONNECT_TIMEOUT_MS,
  contentGateDecision,
  CONTENT_GATE_CAP_MS,
  CONTENT_GATE_POLL_MS,
  directPasteMessage,
  discardPendingSession,
  dropReportFromKasmMessage,
  formatLeaseClock,
  frameReportDecision,
  isDirectPasteKey,
  kasmQualityMessage,
  kasmRefreshMessage,
  kasmResizeMode,
  MAX_RECONNECT_ATTEMPTS,
  newWatcherId,
  nextNullLeasePolls,
  POST_PROMOTION_CHECK_DELAYS_MS,
  postPromotionRefreshDecision,
  promotePendingSession,
  reconnectAttemptReissues,
  reconnectDelayMs,
  reconnectOverlayMode,
  sessionRequestDecision,
  sessionSwapKey,
  shouldExitControlView,
  STALE_CONTROL_NULL_LEASE_POLLS,
  statusFromKasmState,
  streamDisconnectEvent,
  streamRecoveredEvent,
  WATCH_HEARTBEAT_MS,
  withPendingConnected,
  withPendingSession,
  type FrameContentVerdict,
  type KasmDropReport,
  type PlayerQuality,
  type PlayerScale,
  type PlayerStatus,
  type ReconnectOwner,
  type SessionSwapState,
} from "./remote-player-logic";

export {
  buildKasmEmbedUrl,
  canvasSampleHasContent,
  connectingMaskVisible,
  CONNECT_TIMEOUT_MS,
  contentGateDecision,
  CONTENT_GATE_CAP_MS,
  CONTENT_GATE_POLL_MS,
  dropReportFromKasmMessage,
  formatLeaseClock,
  frameReportDecision,
  MAX_RECONNECT_ATTEMPTS,
  newWatcherId,
  nextNullLeasePolls,
  reconnectAttemptReissues,
  reconnectDelayMs,
  reconnectOverlayMode,
  sessionRequestDecision,
  sessionSwapKey,
  shouldExitControlView,
  STALE_CONTROL_NULL_LEASE_POLLS,
  streamDisconnectEvent,
  streamRecoveredEvent,
  WATCH_HEARTBEAT_MS,
  withPendingConnected,
  type FrameContentVerdict,
  type KasmDropReport,
  type PlayerQuality,
  type PlayerScale,
  type PlayerStatus,
  type ReconnectOwner,
  type SessionSwapState,
};

/** One physical frame slot: the session it carries, a mount
 * counter that reloads its iframe in place (reconnect retries),
 * and the last status its client reported. A slot keeps its
 * iframe element from load through promotion — the element is
 * what holds the stream, so identity follows the session, not
 * the live/pending role. */
interface FrameSlot {
  session: RemoteSession;
  mountKey: number;
  status: PlayerStatus;
}

/** The player's frame state: the pure swap machine plus the
 * two physical slots (the live one on screen, the pending one
 * loading underneath it during a mode switch). */
interface PlayerFrames {
  swap: SessionSwapState;
  slots: [FrameSlot | null, FrameSlot | null];
  liveIndex: 0 | 1;
}

export function RemotePlayer({
  adapter,
  profileId,
  locale,
  session,
  leaseExpiresAt,
  viewerCount,
  heldBySelf = false,
  onTakeOverHere,
  onDisconnect,
  onReconnectSession,
  onLeaseExpired,
  toolbarStatus,
  toolbarPrimaryAction,
}: {
  adapter: BrowserAdapter;
  profileId: string;
  locale: Locale;
  session: RemoteSession;
  /** Control-lease expiry from the detail poll, when known. */
  leaseExpiresAt?: string | null;
  viewerCount?: number | null;
  /**
   * The current account itself holds the lease (another window
   * or tab of the same user). Distinct copy and a take-over-here
   * action: acquiring as the same holder succeeds, so the user
   * can pull control into this window instead of hunting for
   * the other one.
   */
  heldBySelf?: boolean;
  /** Pull this account's own lease into this window. */
  onTakeOverHere?: () => void;
  onDisconnect?: () => void;
  /**
   * Fresh session for a reconnect (tokens are short-lived):
   * used by the manual retry and by the auto-reconnect
   * escalation every MAX_RECONNECT_ATTEMPTS failures. The
   * host owns the mode decision (reissueMode /
   * reissueFallbackMode) and swaps the session in.
   */
  onReconnectSession?: () => Promise<RemoteSession>;
  /** Fired once when the control lease countdown reaches zero. */
  onLeaseExpired?: () => void;
  /**
   * Detail-level lease status rendered in the toolbar's left
   * (status) cluster, next to the mode indicator: the holder
   * label and lease countdown, plus the Extend action in
   * control mode.
   */
  toolbarStatus?: ReactNode;
  /**
   * Detail-level primary mode action rendered in the
   * toolbar's primary slot, left of Disconnect: Take over in
   * watch mode, Return to AI in control mode — one slot, so
   * the bar never reshuffles between modes.
   */
  toolbarPrimaryAction?: ReactNode;
}) {
  const t = messages(locale);
  const openUpgrade = useUpgradeGate();
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameElsRef = useRef<(HTMLIFrameElement | null)[]>([null, null]);
  // The session prop is the host's *requested* session; what is
  // on screen is the live slot's session. A requested mode
  // switch loads in the pending slot first and promotes only
  // through the content gate, so the two differ exactly
  // during a switch.
  const [frames, setFrames] = useState<PlayerFrames>(() => ({
    swap: {
      liveKey: sessionSwapKey(session),
      liveMode: session.mode,
      pendingKey: null,
      pendingMode: null,
      pendingConnected: false,
    },
    slots: [{ session, mountKey: 0, status: "connecting" }, null],
    liveIndex: 0,
  }));
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const liveSlot = frames.slots[frames.liveIndex]!;
  const pendingSlot = frames.slots[1 - frames.liveIndex];
  const activeSession = liveSlot.session;
  const mode = activeSession.mode;
  const entitled = clearEntitled(activeSession);
  const status = liveSlot.status;
  const sessionRef = useRef(activeSession);
  sessionRef.current = activeSession;
  const onReconnectSessionRef = useRef(onReconnectSession);
  onReconnectSessionRef.current = onReconnectSession;
  const intentionalRef = useRef(false);
  const attemptRef = useRef(0);
  const pendingAttemptRef = useRef(0);
  // The session key the one automatic swap resync was spent
  // on; a fresh requested session earns a fresh one.
  const swapResyncKeyRef = useRef<string | null>(null);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The content gate's timers while it is armed: the sampling
  // interval and the cap timeout, plus the key and start time
  // of the pending session they belong to.
  const contentPollRef = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );
  const contentCapRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentGateRef = useRef<{ key: string; startedAt: number } | null>(
    null,
  );
  // The reusable sampling surface for the content gate: the
  // pending canvas is drawn into it at grid size and read back.
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // A pending retry reload is already scheduled: the failing
  // client can report its disconnect several times (its own
  // reconnect loop), and only the first report arms a retry.
  const pendingRetryArmedRef = useRef(false);
  const handlePendingFailureRef = useRef<(key: string) => void>(() => {});
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [quality, setQuality] = useState<PlayerQuality>(
    clearEntitled(session) ? "clear" : "smooth",
  );
  const [scale, setScale] = useState<PlayerScale>("fit");
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  // Camera passthrough: local capture runs only while the user
  // turns it on here; the toggle exists only when the session
  // issued a camera channel (profile setting on).
  const captureRef = useRef<CameraCapture | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [leaseNow, setLeaseNow] = useState(() => Date.now());
  const statusRef = useRef(status);
  statusRef.current = status;
  // Who owns recovery while the live stream is down (ADR-0057):
  // "client" while the framed client's own auto-reconnect is
  // working (small hint, no mask), "shell" once the shell's
  // re-issue loop takes over (opaque mask). Rests at "shell"
  // before a session first connects, so a fresh frame's own
  // connecting screen is never exposed by the hint path.
  const [reconnectOwner, setReconnectOwner] =
    useState<ReconnectOwner>("shell");
  // Operation-stream telemetry for disconnect episodes: when
  // the live stream last connected, the framed client's latest
  // drop report (newer client builds send one per drop; older
  // builds send none and the episode runs on state transitions
  // alone), and the open episode, if any.
  const connectedAtRef = useRef<number | null>(null);
  const dropReportRef = useRef<{
    report: KasmDropReport;
    at: number;
  } | null>(null);
  const episodeRef = useRef<{
    startedAt: number;
    clientAttempt: number | null;
    shellTookOver: boolean;
  } | null>(null);

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) clearTimeout(timer);
    timersRef.current = [];
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    timersRef.current.push(setTimeout(fn, ms));
  }, []);

  const postToFrame = useCallback((message: Record<string, unknown>) => {
    frameElsRef.current[
      framesRef.current.liveIndex
    ]?.contentWindow?.postMessage(message, "*");
  }, []);

  const postToPendingFrame = useCallback(
    (message: Record<string, unknown>) => {
      const current = framesRef.current;
      frameElsRef.current[
        1 - current.liveIndex
      ]?.contentWindow?.postMessage(message, "*");
    },
    [],
  );

  const setLiveStatus = useCallback((next: PlayerStatus) => {
    setFrames((prev) => {
      const slot = prev.slots[prev.liveIndex];
      if (!slot || slot.status === next) return prev;
      const slots: PlayerFrames["slots"] = [...prev.slots];
      slots[prev.liveIndex] = { ...slot, status: next };
      return { ...prev, slots };
    });
  }, []);

  /** Reload the live frame in place with the same session. */
  const bumpLiveMount = useCallback(() => {
    setFrames((prev) => {
      const slot = prev.slots[prev.liveIndex];
      if (!slot) return prev;
      const slots: PlayerFrames["slots"] = [...prev.slots];
      slots[prev.liveIndex] = {
        ...slot,
        mountKey: slot.mountKey + 1,
        status: "connecting",
      };
      return { ...prev, slots };
    });
  }, []);

  // Replace the live frame's session in place (a reconnect
  // re-issuance: same mode, fresh token). The picture is
  // already down when this runs, so — unlike a mode switch —
  // there is nothing to protect by buffering.
  const applyLiveSession = useCallback((fresh: RemoteSession) => {
    setFrames((prev) => {
      const slot = prev.slots[prev.liveIndex];
      if (!slot) return prev;
      if (sessionSwapKey(fresh) === sessionSwapKey(slot.session))
        return prev;
      const slots: PlayerFrames["slots"] = [...prev.slots];
      slots[prev.liveIndex] = {
        session: fresh,
        mountKey: slot.mountKey + 1,
        status: "connecting",
      };
      return {
        ...prev,
        swap: {
          ...prev.swap,
          liveKey: sessionSwapKey(fresh),
          liveMode: fresh.mode,
        },
        slots,
      };
    });
  }, []);

  const clearPendingTimer = useCallback(() => {
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
  }, []);

  /** Stop the content gate's timers; the gate itself is just
   * bookkeeping over the pending slot, so every path that
   * promotes, discards, or supersedes the pending session
   * runs this. */
  const clearContentGate = useCallback(() => {
    if (contentPollRef.current) {
      clearInterval(contentPollRef.current);
      contentPollRef.current = null;
    }
    if (contentCapRef.current) {
      clearTimeout(contentCapRef.current);
      contentCapRef.current = null;
    }
    contentGateRef.current = null;
  }, []);

  /**
   * One sample of a frame's canvas. The framed page
   * is served from the console's own origin in both editions
   * (the token-scoped takeover route on the console's host),
   * so its document is readable; the desktop canvas is the
   * largest canvas in it. A document that cannot be read at
   * all reports "unavailable" — callers then fall back to
   * behavior that does not depend on the sample, instead of
   * stranding the switch on a check they cannot perform.
   */
  const sampleFrameContent = useCallback(
    (index: 0 | 1): FrameContentVerdict => {
      const el = frameElsRef.current[index];
      if (!el) return "blank";
    let doc: Document | null = null;
    try {
      doc = el.contentDocument;
    } catch {
      return "unavailable";
    }
    if (!doc) return "unavailable";
    let largest: HTMLCanvasElement | null = null;
    let largestArea = 0;
    for (const canvas of doc.querySelectorAll("canvas")) {
      const area = canvas.width * canvas.height;
      if (area > largestArea) {
        largest = canvas;
        largestArea = area;
      }
    }
    if (!largest || largestArea === 0) return "blank";
    try {
      if (!sampleCanvasRef.current) {
        const surface = document.createElement("canvas");
        surface.width = 16;
        surface.height = 16;
        sampleCanvasRef.current = surface;
      }
      const surface = sampleCanvasRef.current;
      const ctx = surface.getContext("2d", {
        willReadFrequently: true,
      });
      if (!ctx) return "unavailable";
      ctx.drawImage(largest, 0, 0, surface.width, surface.height);
      const pixels = ctx.getImageData(
        0,
        0,
        surface.width,
        surface.height,
      ).data;
      return canvasSampleHasContent(pixels) ? "content" : "blank";
    } catch {
      return "unavailable";
    }
  }, []);

  const samplePendingContent = useCallback(
    (): FrameContentVerdict =>
      sampleFrameContent((1 - framesRef.current.liveIndex) as 0 | 1),
    [sampleFrameContent],
  );

  const sampleLiveContent = useCallback(
    (): FrameContentVerdict =>
      sampleFrameContent(framesRef.current.liveIndex),
    [sampleFrameContent],
  );

  // Post-promotion verification (ADR-0052): the promotion
  // refresh is posted while the switch's initial burst is
  // still draining through the promoted client's queue, and
  // its response can lose rects the same way the first frame
  // did. Once the burst has drained, re-sample the live
  // canvas; while it still reads blank, ask the live client
  // for another full frame — a refresh requested into a
  // drained queue repaints completely. Bounded by
  // POST_PROMOTION_CHECK_DELAYS_MS and keyed to the promoted
  // session, so a superseding session ends the checks.
  const postPromotionTimerRef =
    useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPostPromotionCheck = useCallback(() => {
    if (postPromotionTimerRef.current) {
      clearTimeout(postPromotionTimerRef.current);
      postPromotionTimerRef.current = null;
    }
  }, []);
  const schedulePostPromotionCheck = useCallback(
    (key: string, checkIndex: number) => {
      clearPostPromotionCheck();
      const delay = POST_PROMOTION_CHECK_DELAYS_MS[checkIndex];
      if (delay === undefined) return;
      postPromotionTimerRef.current = setTimeout(() => {
        postPromotionTimerRef.current = null;
        if (framesRef.current.swap.liveKey !== key) return;
        const decision = postPromotionRefreshDecision({
          verdict: sampleLiveContent(),
          checkIndex,
        });
        if (decision !== "refresh") return;
        postToFrame(kasmRefreshMessage());
        schedulePostPromotionCheck(key, checkIndex + 1);
      }, delay);
    },
    [clearPostPromotionCheck, postToFrame, sampleLiveContent],
  );

  const armPendingTimeout = useCallback(
    (key: string) => {
      clearPendingTimer();
      pendingTimerRef.current = setTimeout(() => {
        pendingTimerRef.current = null;
        // A pending frame that never reports is a failed
        // switch attempt, handled exactly like its disconnect.
        if (
          frameReportDecision(
            framesRef.current.swap,
            key,
            "disconnected",
          ) === "discard-pending"
        ) {
          handlePendingFailureRef.current(key);
        }
      }, CONNECT_TIMEOUT_MS);
    },
    [clearPendingTimer],
  );

  // Load a requested session in the hidden slot underneath
  // the live frame; it promotes only through the content
  // gate once its client reports connected. A pending
  // session that never landed is superseded.
  const bufferSession = useCallback(
    (next: RemoteSession) => {
      pendingAttemptRef.current = 0;
      pendingRetryArmedRef.current = false;
      setFrames((prev) => {
        const slots: PlayerFrames["slots"] = [...prev.slots];
        slots[1 - prev.liveIndex] = {
          session: next,
          mountKey: 0,
          status: "connecting",
        };
        return { ...prev, swap: withPendingSession(prev.swap, next), slots };
      });
      armPendingTimeout(sessionSwapKey(next));
    },
    [armPendingTimeout],
  );

  /** Drop the pending frame; the live frame is never touched. */
  const discardPending = useCallback(() => {
    clearPendingTimer();
    clearContentGate();
    pendingAttemptRef.current = 0;
    pendingRetryArmedRef.current = false;
    setFrames((prev) => {
      if (!prev.slots[1 - prev.liveIndex]) return prev;
      const slots: PlayerFrames["slots"] = [...prev.slots];
      slots[1 - prev.liveIndex] = null;
      return { ...prev, swap: discardPendingSession(prev.swap), slots };
    });
  }, [clearContentGate, clearPendingTimer]);

  // The pending frame has painted real content (or the gate
  // ruled the wait over): it becomes the live frame in place —
  // same element, same stream — and the old frame is unloaded
  // only now. Promotion also asks the incoming client for a
  // full framebuffer refresh (ADR-0051): the gate samples the
  // canvas backing store, but the client's painting is purely
  // update-driven — a first frame lost among superseded queued
  // frames is never repainted, and under the Original scale
  // (resize=off) no resize path ever forces one either, so the
  // promoted stream could stay black on a static remote
  // screen, which sends no further updates. The refresh makes
  // the server re-send the whole frame; the client repaints
  // it through the normal path, whichever scale is selected.
  // Production re-verification of ADR-0051 showed the refresh
  // alone is not enough: it is requested while the initial
  // burst is still draining, so its response can lose rects
  // the same way. The promoted session therefore also gets
  // the post-promotion verification above (ADR-0052): while
  // the live canvas still samples blank after the burst, the
  // shell asks the live client for another full frame.
  const promotePending = useCallback(() => {
    postToPendingFrame(kasmRefreshMessage());
    clearPendingTimer();
    clearContentGate();
    // The promoted stream connected while it was pending; its
    // connected clock starts at the swap the viewer sees.
    connectedAtRef.current = Date.now();
    const promotedKey = framesRef.current.swap.pendingKey;
    pendingAttemptRef.current = 0;
    pendingRetryArmedRef.current = false;
    swapResyncKeyRef.current = null;
    attemptRef.current = 0;
    setFrames((prev) => {
      const pending = prev.slots[1 - prev.liveIndex];
      if (!pending) return prev;
      const slots: PlayerFrames["slots"] = [...prev.slots];
      slots[1 - prev.liveIndex] = { ...pending, status: "connected" };
      slots[prev.liveIndex] = null;
      return {
        swap: promotePendingSession(prev.swap),
        slots,
        liveIndex: (1 - prev.liveIndex) as 0 | 1,
      };
    });
    if (promotedKey) schedulePostPromotionCheck(promotedKey, 0);
  }, [
    clearContentGate,
    clearPendingTimer,
    postToPendingFrame,
    schedulePostPromotionCheck,
  ]);
  const promotePendingRef = useRef(promotePending);
  promotePendingRef.current = promotePending;

  /**
   * The pending frame's client reported connected: arm the
   * content gate instead of promoting. The connect report
   * only means the RFB handshake finished — the first frame
   * lands seconds later, and promoting on the report showed
   * the new frame's black canvas for exactly that long
   * (ADR-0050). The gate samples the pending canvas until it
   * holds a picture; the cap promotes regardless, so a
   * genuinely black desktop lands within a bounded wait.
   * The connect timeout's job is done at this point — the
   * cap timer replaces it.
   */
  const armContentGate = useCallback(
    (key: string) => {
      clearPendingTimer();
      clearContentGate();
      setFrames((prev) => {
        if (prev.swap.pendingKey !== key) return prev;
        return { ...prev, swap: withPendingConnected(prev.swap) };
      });
      const startedAt = Date.now();
      contentGateRef.current = { key, startedAt };
      const tick = () => {
        const gate = contentGateRef.current;
        if (!gate || gate.key !== key) return;
        if (framesRef.current.swap.pendingKey !== key) return;
        const decision = contentGateDecision({
          verdict: samplePendingContent(),
          waitedMs: Date.now() - gate.startedAt,
        });
        if (decision === "promote") promotePendingRef.current();
      };
      contentPollRef.current = setInterval(tick, CONTENT_GATE_POLL_MS);
      tick();
      contentCapRef.current = setTimeout(() => {
        const gate = contentGateRef.current;
        if (!gate || gate.key !== key) return;
        if (framesRef.current.swap.pendingKey !== key) return;
        promotePendingRef.current();
      }, CONTENT_GATE_CAP_MS);
    },
    [clearContentGate, clearPendingTimer, samplePendingContent],
  );

  // A pending frame that will not connect: reload it with
  // backoff a few times, then drop it and ask the host for a
  // fresh session — the host owns the mode decision, and its
  // answer either buffers again under a fresh token or lands
  // the view in the other mode. One automatic resync per
  // requested session; if the fresh session also cannot land,
  // the live picture stays up and the user drives the next
  // step from the toolbar. The live frame is never touched
  // by any of this.
  const handlePendingFailure = useCallback(
    (key: string) => {
      if (framesRef.current.swap.pendingKey !== key) return;
      clearContentGate();
      if (pendingRetryArmedRef.current) return;
      pendingAttemptRef.current += 1;
      const attempt = pendingAttemptRef.current;
      if (attempt <= MAX_RECONNECT_ATTEMPTS) {
        pendingRetryArmedRef.current = true;
        later(() => {
          pendingRetryArmedRef.current = false;
          if (framesRef.current.swap.pendingKey !== key) return;
          setFrames((prev) => {
            const idx = 1 - prev.liveIndex;
            const slot = prev.slots[idx];
            if (!slot || sessionSwapKey(slot.session) !== key) return prev;
            const slots: PlayerFrames["slots"] = [...prev.slots];
            slots[idx] = {
              ...slot,
              mountKey: slot.mountKey + 1,
              status: "connecting",
            };
            return { ...prev, slots };
          });
          armPendingTimeout(key);
        }, reconnectDelayMs(attempt - 1));
        return;
      }
      discardPending();
      if (swapResyncKeyRef.current === key) return;
      swapResyncKeyRef.current = key;
      const resync = onReconnectSessionRef.current;
      if (!resync) return;
      void resync()
        .then((fresh) => {
          const decision = sessionRequestDecision(
            framesRef.current.swap,
            fresh,
          );
          if (decision === "replace-live") applyLiveSession(fresh);
          else if (decision === "buffer") bufferSession(fresh);
        })
        .catch(() => {
          // The host could not re-issue either; the live
          // picture stays and the toolbar stays truthful.
        });
    },
    [
      applyLiveSession,
      armPendingTimeout,
      bufferSession,
      clearContentGate,
      discardPending,
      later,
    ],
  );
  handlePendingFailureRef.current = handlePendingFailure;

  // Append one stream event to the profile's operation stream.
  // Best-effort by design: an adapter without the method, a
  // backend without the route, or a transient failure all drop
  // the event silently — telemetry never disturbs the player.
  const reportStreamEvent = useCallback(
    (event: StreamEventInput) => {
      const record = adapter.recordStreamEvent;
      if (!record) return;
      void record.call(adapter, profileId, event).catch(() => {});
    },
    [adapter, profileId],
  );

  // Open a disconnect episode and record its streamDisconnect
  // entry. The client's drop report counts only when it just
  // arrived for this drop; without one (older client builds)
  // the entry carries the path's floors instead of the client's
  // own numbers, and reason/code stay absent.
  const openStreamEpisode = useCallback(
    (input: {
      shellTookOver: boolean;
      attemptFloor: number;
      autoReconnectFloor: boolean;
    }) => {
      if (episodeRef.current || intentionalRef.current) return;
      const now = Date.now();
      const drop =
        dropReportRef.current && now - dropReportRef.current.at < 10_000
          ? dropReportRef.current.report
          : null;
      episodeRef.current = {
        startedAt: now,
        clientAttempt: drop?.attempt ?? null,
        shellTookOver: input.shellTookOver,
      };
      reportStreamEvent(
        streamDisconnectEvent({
          drop,
          secondsConnected:
            connectedAtRef.current !== null
              ? (now - connectedAtRef.current) / 1000
              : null,
          attempt: drop?.attempt ?? input.attemptFloor,
          autoReconnect: drop?.autoReconnect ?? input.autoReconnectFloor,
        }),
      );
    },
    [reportStreamEvent],
  );

  // Close the open episode with its streamRecovered entry,
  // naming the side that brought the stream back. Read the
  // shell attempt counter before the connected handler resets
  // it for the next loop.
  const closeStreamEpisode = useCallback(() => {
    const episode = episodeRef.current;
    if (!episode) return;
    episodeRef.current = null;
    reportStreamEvent(
      streamRecoveredEvent({
        recoveredBy: episode.shellTookOver ? "shell" : "client",
        downSeconds: (Date.now() - episode.startedAt) / 1000,
        clientAttempt: episode.clientAttempt,
        shellAttempts: attemptRef.current,
      }),
    );
  }, [reportStreamEvent]);

  // One failed attempt: show the reconnecting state and retry
  // after the backoff delay. Retries never run out while the
  // player is mounted (ADR-0042) — the first ones remount the
  // frame with the same session, every MAX_RECONNECT_ATTEMPTS-th
  // failure escalates to a fresh session issued by the host
  // (its token may have expired), and a failed escalation just
  // schedules the next attempt.
  const scheduleReconnect = useCallback(() => {
    if (intentionalRef.current) return;
    // The shell's loop owns recovery from here: the opaque
    // mask may cover the player, and an open episode resolves
    // as shell-recovered when the stream returns.
    setReconnectOwner("shell");
    if (episodeRef.current) episodeRef.current.shellTookOver = true;
    setLiveStatus("reconnecting");
    attemptRef.current += 1;
    const attempt = attemptRef.current;
    const delay = reconnectDelayMs(attempt - 1);
    later(() => {
      if (intentionalRef.current) return;
      // The framed client's own reconnect may have recovered
      // while this timer was pending; never tear down a
      // healthy stream in order to retry.
      if (statusRef.current === "connected") return;
      if (
        reconnectAttemptReissues(attempt, !!onReconnectSessionRef.current)
      ) {
        void onReconnectSessionRef
          .current?.()
          .then((fresh) => {
            // The host also swaps the session prop in;
            // whichever lands first applies it, the other
            // sees the same key and stands down.
            applyLiveSession(fresh);
          })
          .catch(() => scheduleReconnect());
        return;
      }
      bumpLiveMount();
    }, delay);
  }, [applyLiveSession, bumpLiveMount, later, setLiveStatus]);

  // (Re)arm the connect timeout whenever a fresh frame mounts.
  // A frame that never connects is a failed attempt like any
  // other: it feeds the reconnect loop instead of settling
  // into a dead-end error.
  useEffect(() => {
    if (status !== "connecting") return;
    const timer = setTimeout(() => {
      if (statusRef.current === "connecting") scheduleReconnect();
    }, CONNECT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [frames.liveIndex, liveSlot.mountKey, status, scheduleReconnect]);

  // Client -> shell messages from the framed KasmVNC clients.
  // Messages route by source frame: the pending frame's
  // connection reports drive the swap (promote on connected,
  // fail the attempt on disconnect) and everything else it
  // sends is ignored until it is live; the live frame runs
  // the ordinary stream lifecycle below.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { action?: string; value?: unknown } | null;
      if (!data || typeof data.action !== "string") return;
      const sourceIndex = frameElsRef.current.findIndex(
        (el) => el !== null && el.contentWindow === event.source,
      );
      if (sourceIndex < 0) return;
      const current = framesRef.current;
      const slot = current.slots[sourceIndex];
      if (!slot) return;
      if (sourceIndex !== current.liveIndex) {
        if (
          data.action === "connection_state" ||
          data.action === "disconnectrx"
        ) {
          const reported =
            data.action === "disconnectrx"
              ? ("disconnected" as PlayerStatus)
              : statusFromKasmState(data.value);
          if (!reported) return;
          const decision = frameReportDecision(
            current.swap,
            sessionSwapKey(slot.session),
            reported,
          );
          if (decision === "await-content")
            armContentGate(sessionSwapKey(slot.session));
          else if (decision === "discard-pending")
            handlePendingFailure(sessionSwapKey(slot.session));
        }
        return;
      }
      switch (data.action) {
        case "stream_disconnect": {
          // The framed client's own drop report (newer client
          // builds): stash it for the episode the matching
          // connection_state transition is about to open.
          const report = dropReportFromKasmMessage(data.value);
          if (report) dropReportRef.current = { report, at: Date.now() };
          return;
        }
        case "connection_state": {
          const next = statusFromKasmState(data.value);
          if (!next) return;
          if (next === "connected") {
            // Close any open episode before the attempt
            // counter resets: the recovery entry reads it.
            closeStreamEpisode();
            connectedAtRef.current = Date.now();
            attemptRef.current = 0;
            setReconnectOwner("client");
            setLiveStatus("connected");
          } else if (next === "reconnecting") {
            // The client's own auto-reconnect is working the
            // drop: it owns recovery (hint, no mask). A drop
            // of an established stream opens its episode here;
            // a still-connecting frame's retry opens none —
            // it was never a stream.
            setReconnectOwner("client");
            if (statusRef.current === "connected") {
              openStreamEpisode({
                shellTookOver: false,
                attemptFloor: 1,
                autoReconnectFloor: true,
              });
            }
            setLiveStatus("reconnecting");
          } else if (next === "disconnected") {
            // The client's retries are exhausted (or never
            // applied): the shell's loop takes over below.
            if (episodeRef.current) {
              episodeRef.current.shellTookOver = true;
            } else if (statusRef.current === "connected") {
              openStreamEpisode({
                shellTookOver: true,
                attemptFloor: 0,
                autoReconnectFloor: false,
              });
            }
            if (!intentionalRef.current) scheduleReconnect();
          } else {
            setLiveStatus(next);
          }
          return;
        }
        case "disconnectrx":
          if (!intentionalRef.current) scheduleReconnect();
          return;
        case "clipboardrx":
          if (sessionRef.current.mode !== "control") return;
          if (typeof data.value === "string" && data.value) {
            void navigator.clipboard?.writeText(data.value).catch(() => {});
          }
          return;
        case "clipboardreq": {
          // The client intercepted a Ctrl+V inside the frame
          // and is holding the keystroke for this answer (the
          // keydown handler below never sees frame keydowns).
          // Always answer: the local clipboard text in control
          // mode; an empty string outside control mode or when
          // the read rejects — an empty answer releases the
          // held keystroke as a plain Ctrl+V against the
          // remote clipboard, and no answer would stall it for
          // the client's full wait window.
          if (sessionRef.current.mode !== "control") {
            postToFrame(clipboardRequestAnswer(null));
            return;
          }
          void navigator.clipboard
            ?.readText()
            .then((text) => postToFrame(clipboardRequestAnswer(text)))
            .catch(() => postToFrame(clipboardRequestAnswer(null)));
          return;
        }
        case "fullscreen":
          if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
          } else {
            void wrapRef.current?.requestFullscreen().catch(() => {});
          }
          return;
        default:
          return;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [armContentGate, closeStreamEpisode, handlePendingFailure, openStreamEpisode, postToFrame, promotePending, scheduleReconnect, setLiveStatus]);

  // Direct paste, parent-document posture: Ctrl+V over the
  // player (control mode only) reads the local clipboard under
  // the keydown's user gesture and posts "clipboardpaste" —
  // the client sets the remote clipboard and injects the
  // Ctrl+V keystroke itself, so the text lands in the focused
  // remote field in one step. A rejected or empty read posts
  // nothing: the keystroke keeps its plain meaning, a Ctrl+V
  // against the remote session's own clipboard. The toolbar
  // Paste button remains the fallback for touch devices and
  // denied permissions.
  //
  // This handler only ever fires while focus is in the parent
  // document (the shell chrome around the frame). Once the
  // user clicks into the remote screen, focus and keydowns
  // live in the framed client's document, which this document
  // never sees — that posture is covered by the client's own
  // interception and the "clipboardreq" answer above. A
  // physical Ctrl+V lands in exactly one document, the one
  // holding focus, so the two paths can never both fire for
  // one keypress and double-paste.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !isDirectPasteKey({
          mode: sessionRef.current.mode,
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
        })
      )
        return;
      event.preventDefault();
      void navigator.clipboard
        ?.readText()
        .then((text) => {
          const message = directPasteMessage(text);
          if (message) postToFrame(message);
        })
        .catch(() => {
          // Clipboard permission denied: silent fall-through.
        });
    };
    wrap.addEventListener("keydown", onKeyDown);
    return () => wrap.removeEventListener("keydown", onKeyDown);
  }, [postToFrame]);

  // The host's requested session, executed through the swap
  // machine: a mode switch buffers underneath the live frame,
  // a same-mode re-issuance replaces the live frame in place,
  // and an echo of a session already live or loading is
  // ignored.
  useEffect(() => {
    const decision = sessionRequestDecision(framesRef.current.swap, session);
    if (decision === "buffer") {
      bufferSession(session);
    } else if (decision === "replace-live") {
      discardPending();
      applyLiveSession(session);
    }
  }, [applyLiveSession, bufferSession, discardPending, session]);

  // A new live session (a promotion, an in-place replacement):
  // reconnect bookkeeping restarts, and the camera channel
  // token dies with the previous session — stop capture
  // instead of pushing into a dead channel.
  const liveKey = frames.swap.liveKey;
  useEffect(() => {
    attemptRef.current = 0;
    intentionalRef.current = false;
    clearTimers();
    // A new live session supersedes any open disconnect
    // episode: the switch itself is what ended it, so it
    // closes without a recovery entry (the lease operations
    // around the switch already tell that story in the
    // stream). Episode state and the connected clock restart
    // with the session.
    episodeRef.current = null;
    dropReportRef.current = null;
    connectedAtRef.current = null;
    setReconnectOwner("shell");
    captureRef.current?.stop();
    captureRef.current = null;
    setCameraOn(false);
  }, [clearTimers, liveKey]);

  // Unmount: everything stops, nothing retries behind it.
  useEffect(
    () => () => {
      intentionalRef.current = true;
      clearTimers();
      clearPendingTimer();
      clearContentGate();
      clearPostPromotionCheck();
      captureRef.current?.stop();
      captureRef.current = null;
    },
    [
      clearContentGate,
      clearPendingTimer,
      clearPostPromotionCheck,
      clearTimers,
    ],
  );

  const stopCamera = useCallback(() => {
    captureRef.current?.stop();
    captureRef.current = null;
    setCameraOn(false);
  }, []);

  const toggleCamera = () => {
    if (cameraOn) {
      stopCamera();
      return;
    }
    const channelUrl = sessionRef.current.cameraWsUrl;
    if (!channelUrl) return;
    setCameraError("");
    const capture = new CameraCapture();
    captureRef.current = capture;
    void capture
      .start(channelUrl)
      .then(() => setCameraOn(true))
      .catch(() => {
        // Denied permission or no camera on this device: one
        // line of copy, no stack of dialogs.
        captureRef.current = null;
        setCameraError(t.playerCameraUnavailable);
      });
  };

  // Watch heartbeat: register as a watcher on entry under this
  // instance's own watcher id, refresh every WATCH_HEARTBEAT_MS,
  // stop on mode switch / unmount (cleanup). The server's watcher
  // window (90s) is several beats wide, so the count stays true
  // instead of flapping to 0 between beats.
  const watcherIdRef = useRef<string | null>(null);
  if (watcherIdRef.current === null) watcherIdRef.current = newWatcherId();
  useEffect(() => {
    if (mode !== "watch") return;
    const watcherId = watcherIdRef.current ?? undefined;
    const beat = () => {
      void adapter.lease(profileId, "watch", undefined, watcherId).catch(() => {});
    };
    beat();
    const timer = setInterval(beat, WATCH_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [adapter, profileId, mode]);

  // Lease countdown tick (control mode only).
  useEffect(() => {
    if (mode !== "control" || !leaseExpiresAt) return;
    const timer = setInterval(() => setLeaseNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [mode, leaseExpiresAt]);

  // Lease expiry falls back to watch mode (host handles the actual
  // release + watch session; fired once per lease).
  const leaseExpiredFiredRef = useRef(false);
  useEffect(() => {
    leaseExpiredFiredRef.current = false;
  }, [leaseExpiresAt, mode]);
  useEffect(() => {
    if (mode !== "control" || !leaseExpiresAt || !onLeaseExpired) return;
    if (leaseExpiredFiredRef.current) return;
    if (leaseNow >= new Date(leaseExpiresAt).getTime()) {
      leaseExpiredFiredRef.current = true;
      onLeaseExpired();
    }
  }, [leaseNow, leaseExpiresAt, mode, onLeaseExpired]);

  useEffect(() => {
    const onChange = () =>
      setIsFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const changeQuality = (next: PlayerQuality) => {
    if (next === "clear" && !entitled) {
      openUpgrade?.("quality");
      return;
    }
    setQuality(next);
    postToFrame(kasmQualityMessage(next));
  };

  const changeScale = (next: PlayerScale) => {
    setScale(next);
    postToFrame({ action: "resize", value: kasmResizeMode(next) });
  };

  // Retry now, from inside the reconnecting state: reset the
  // backoff and try a fresh host-issued session immediately.
  // A failure is not a dead end either — it re-enters the
  // auto-reconnect loop.
  const manualReconnect = () => {
    attemptRef.current = 0;
    clearTimers();
    intentionalRef.current = false;
    // A manual retry is shell-driven recovery: an open
    // episode resolves as shell-recovered, and the mask may
    // cover the frame this retry remounts or re-issues.
    if (episodeRef.current) episodeRef.current.shellTookOver = true;
    setReconnectOwner("shell");
    setLiveStatus("connecting");
    if (onReconnectSession) {
      void onReconnectSession()
        .then((fresh) => applyLiveSession(fresh))
        .catch(() => scheduleReconnect());
    } else {
      bumpLiveMount();
    }
  };

  const disconnect = () => {
    intentionalRef.current = true;
    clearTimers();
    // An intentional end closes any open episode silently:
    // the disconnect entry stands, no recovery is owed.
    episodeRef.current = null;
    stopCamera();
    postToFrame({ action: "terminate" });
    // A buffered switch dies with the view.
    if (pendingSlot) {
      postToPendingFrame({ action: "terminate" });
      discardPending();
    }
    setLiveStatus("disconnected");
    onDisconnect?.();
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void wrapRef.current?.requestFullscreen().catch(() => {});
    }
  };

  const pasteFromClipboard = () => {
    if (mode !== "control") return;
    void navigator.clipboard
      ?.readText()
      .then((text) => {
        if (text) postToFrame({ action: "clipboardsnd", value: text });
      })
      .catch(() => {
        // Clipboard permission denied: silent no-op by design.
      });
  };

  const statusLabel =
    status === "connecting"
      ? t.playerConnecting
      : status === "connected"
        ? t.playerConnected
        : status === "reconnecting"
          ? t.playerReconnecting
          : status === "error"
            ? t.playerConnectFailed
            : t.playerDisconnected;
  const controlsDisabled = status !== "connected";
  // A framed URL is fixed per slot mount: live quality/scale
  // changes go through postMessage, not a reload. The refs
  // carry the values current at (re)mount time — a buffered
  // switch therefore loads with the user's current quality
  // and scale selections, which survive the switch.
  const liveSrc = useMemo(
    () =>
      buildKasmEmbedUrl(
        liveSlot.session,
        qualityRef.current,
        scaleRef.current,
        localeRef.current,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [frames.liveIndex, liveSlot.mountKey, liveSlot.session],
  );
  const pendingSrc = useMemo(
    () =>
      pendingSlot
        ? buildKasmEmbedUrl(
            pendingSlot.session,
            qualityRef.current,
            scaleRef.current,
            localeRef.current,
          )
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingSlot?.mountKey, pendingSlot?.session],
  );

  return (
    <TooltipProvider>
      <div ref={wrapRef} className="relative flex h-full min-h-0 flex-1 flex-col bg-card">
      {/* Toolbar controls carry max-sm:min-h-9: the sm size is
          28px tall, too small a touch target at phone widths;
          desktop density is unchanged. */}
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-card px-3 py-2",
          isFullscreen &&
            "absolute inset-x-4 bottom-4 z-20 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-full border bg-card/95 px-4 py-2 shadow-lg backdrop-blur",
        )}
      >
        {/* Left cluster: status, not actions — connection,
            mode, the host's lease status, viewers. The right
            side is grouped controls: view options, mode
            actions, then the primary mode action and
            Disconnect behind a divider. */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-[11px] leading-4 font-medium text-foreground">
            <span
              aria-hidden
              className={
                status === "connected"
                  ? "size-2 shrink-0 rounded-full bg-success"
                  : status === "error"
                    ? "size-2 shrink-0 rounded-full bg-destructive"
                    : "size-2 shrink-0 rounded-full bg-muted-foreground/50"
              }
            />
            {statusLabel}
          </span>
          {mode === "watch" ? (
            <span className="flex h-6 items-center gap-1 rounded-full border border-border px-2 text-[11px] font-normal text-muted-foreground">
              <Eye className="size-3.5" /> {t.watchingReadOnly}
            </span>
          ) : (
            <span className="flex h-6 items-center gap-1 rounded-full border border-warning/40 bg-warning-muted px-2 text-[11px] font-medium text-warning-muted-foreground">
              <Hand className="size-3.5" /> {t.humanTakeover}
            </span>
          )}
          {toolbarStatus}
          {heldBySelf && mode === "watch" && (
            <>
              <Badge variant="outline">{t.playerHeldBySelf}</Badge>
              {onTakeOverHere && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 rounded-md max-sm:min-h-9"
                  onClick={onTakeOverHere}
                >
                  <Hand className="size-4" /> {t.playerTakeOverHere}
                </Button>
              )}
            </>
          )}
          {viewerCount != null && (
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <Users className="size-3.5" />
              {t.playerViewers(viewerCount)}
            </span>
          )}
        </div>
        <span className="flex-1" />
        <div className="flex items-center gap-1">
        <Select
          value={quality}
          onValueChange={(value) => changeQuality(value as PlayerQuality)}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <SelectTrigger
                aria-label={t.playerQuality}
                className="w-auto min-w-24 rounded-md bg-sidebar text-xs max-sm:min-h-9"
              >
                <Gauge className="size-4 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
            </TooltipTrigger>
            <TooltipContent>{t.playerQualityTip}</TooltipContent>
          </Tooltip>
          <SelectContent>
            <SelectItem value="smooth">{t.playerQualitySmooth}</SelectItem>
            <SelectItem value="clear" disabled={!entitled && !openUpgrade}>
              {t.playerQualityClear}
              {!entitled &&
                (openUpgrade ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex">
                        <Lock className="size-3.5" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t.playerQualityClearLocked}
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <Lock className="size-3.5" />
                ))}
            </SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={scale}
          onValueChange={(value) => changeScale(value as PlayerScale)}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <SelectTrigger
                aria-label={t.playerScale}
                className="w-auto min-w-28 rounded-md bg-sidebar text-xs max-sm:min-h-9"
              >
                <Scaling className="size-4 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
            </TooltipTrigger>
            <TooltipContent>{t.playerScaleTip}</TooltipContent>
          </Tooltip>
          <SelectContent>
            <SelectItem value="fit">{t.playerScaleFit}</SelectItem>
            <SelectItem value="original">{t.playerScaleOriginal}</SelectItem>
            <SelectItem value="stretch">{t.playerScaleStretch}</SelectItem>
          </SelectContent>
        </Select>
        </div>
        {(mode === "control" || cameraChannelVisible(activeSession)) && (
          <div className="flex items-center gap-1">
            {mode === "control" && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-md max-sm:min-h-9"
                    disabled={controlsDisabled}
                    onClick={pasteFromClipboard}
                  >
                    <ClipboardPaste className="size-4" /> {t.playerPaste}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.playerPasteTip}</TooltipContent>
              </Tooltip>
            )}
            {cameraChannelVisible(activeSession) && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant={cameraOn ? "default" : "outline"}
                    className="h-8 rounded-md max-sm:min-h-9"
                    aria-pressed={cameraOn}
                    onClick={toggleCamera}
                  >
                    {cameraOn ? (
                      <Video className="size-4" />
                    ) : (
                      <VideoOff className="size-4" />
                    )}{" "}
                    {t.playerCamera}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.playerCameraTip}</TooltipContent>
              </Tooltip>
            )}
            {cameraError && (
              <span className="text-[13px] text-destructive">
                {cameraError}
              </span>
            )}
          </div>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="rounded-md max-sm:min-h-9"
              aria-label={t.playerFullscreen}
              onClick={toggleFullscreen}
            >
              {isFullscreen ? (
                <Minimize className="size-4" />
              ) : (
                <Maximize className="size-4" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t.playerFullscreenTip}</TooltipContent>
        </Tooltip>
        {toolbarPrimaryAction && (
          <>
            <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
            {toolbarPrimaryAction}
          </>
        )}
        {(status === "reconnecting" ||
          status === "error" ||
          status === "disconnected") && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="sm"
                className="h-8 rounded-md max-sm:min-h-9"
                onClick={manualReconnect}
              >
                <RefreshCw className="size-4" /> {t.playerReconnect}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t.playerReconnectTip}</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 rounded-md text-muted-foreground max-sm:min-h-9 hover:bg-destructive/10 hover:text-destructive"
              onClick={disconnect}
            >
              <Unplug className="size-4" /> {t.playerDisconnect}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t.playerDisconnectTip}</TooltipContent>
        </Tooltip>
      </div>
      <div
        className={`relative min-h-0 flex-1 bg-muted/40 ${
          scale === "original" ? "overflow-auto" : "overflow-hidden"
        }`}
      >
        {frames.slots.map((slot, index) =>
          slot ? (
            <iframe
              key={index}
              ref={(el) => {
                frameElsRef.current[index] = el;
              }}
              src={
                index === frames.liveIndex
                  ? status === "disconnected"
                    ? "about:blank"
                    : liveSrc
                  : (pendingSrc ?? "about:blank")
              }
              title={statusLabel}
              aria-hidden={index !== frames.liveIndex}
              className={
                index === frames.liveIndex
                  ? cn(
                      "h-full w-full border-0",
                      // Input freezes on the live frame while a
                      // switch is buffered: in the control ->
                      // watch direction the lease is already
                      // released, so nothing may keep claiming
                      // control through the old frame.
                      pendingSlot && "pointer-events-none",
                    )
                  : "invisible absolute inset-0 h-full w-full border-0"
              }
              allow="clipboard-read; clipboard-write; fullscreen"
            />
          ) : null,
        )}
        {pendingSlot && (
          <div className="absolute top-3 right-3 z-10 flex items-center gap-1.5 rounded-full border border-border bg-card/95 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm backdrop-blur">
            <Loader2 className="size-3.5 animate-spin" />
            {t.playerSwitching}
          </div>
        )}
        {connectingMaskVisible({
          status,
          swapPending: pendingSlot != null,
        }) && (
          // Opaque on purpose: the frame underneath is already
          // loading the Kasm client, whose watermark and native
          // "Connecting" text must never show through the shell's
          // own connecting state (a translucent Skeleton leaked
          // both). Same solid treatment as the reconnecting and
          // disconnected overlays below.
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center">
            <span className="flex items-center gap-2 text-[15px] font-medium">
              <Loader2 className="size-4 animate-spin" />
              {t.playerConnecting}
            </span>
          </div>
        )}
        {reconnectOverlayMode({ status, owner: reconnectOwner }) ===
          "hint" && (
          // Client-owned recovery (ADR-0057): the framed
          // client is inside its own reconnect attempts, so
          // the shell adds only this small non-covering hint —
          // masking the whole player for a few seconds of
          // client recovery reads as a total failure. The
          // toolbar keeps the manual Reconnect action.
          <div className="absolute top-3 left-3 z-10 flex items-center gap-1.5 rounded-full border border-border bg-card/95 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm backdrop-blur">
            <Loader2 className="size-3.5 animate-spin" />
            {t.playerReconnecting}
          </div>
        )}
        {reconnectOverlayMode({ status, owner: reconnectOwner }) ===
          "mask" && (
          // Shell-owned recovery: the frame underneath is
          // being remounted or re-issued, so the opaque mask
          // covers it exactly like the connecting mask does.
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center">
            <span className="flex items-center gap-2 text-[15px] font-medium">
              <Loader2 className="size-4 animate-spin" />
              {t.playerReconnecting}
            </span>
            <Button type="button" onClick={manualReconnect}>
              <RefreshCw /> {t.playerReconnect}
            </Button>
          </div>
        )}
        {status === "disconnected" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center">
            <p className="text-[15px] font-medium">{t.playerDisconnected}</p>
            <Button type="button" onClick={manualReconnect}>
              <RefreshCw /> {t.playerReconnect}
            </Button>
          </div>
        )}
        {status === "error" && (
          // Retained for the PlayerStatus union; drops and
          // connect timeouts no longer settle here (ADR-0042) —
          // they stay in the reconnecting loop above.
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center">
            <p className="text-[15px] font-medium">
              {t.playerConnectFailed}
            </p>
            <Button type="button" onClick={manualReconnect}>
              <RefreshCw /> {t.playerReconnect}
            </Button>
          </div>
        )}
      </div>
      </div>
    </TooltipProvider>
  );
}
