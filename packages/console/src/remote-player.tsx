/// <reference path="./novnc.d.ts" />
/**
 * RemotePlayer (@veltab/console): Veltab's own player shell over
 * the noVNC RFB core. The frame streams straight from the
 * websockify WebSocket (adapter.remoteSession().wsUrl) — the
 * noVNC page is no longer embedded in an iframe; it remains only
 * as the pop-out target. Server-side enforcement is unchanged:
 * watch sessions land on the view-only VNC instance and the token
 * is mode-scoped, so viewOnly here is presentation, not the only
 * barrier.
 *
 * Behavior: quality presets (smooth/clear) mapped to RFB
 * quality/compression levels, fit/original/stretch scaling from
 * RFB viewport flags, fullscreen, clipboard in control mode,
 * backoff auto-reconnect with a manual retry, a 15s connect
 * timeout into a one-line error state, and — in watch mode — a
 * 60s lease "watch" heartbeat that registers this viewer with the
 * server (drives the viewer count; Cloud meters watch minutes
 * from the same heartbeat).
 */
import RFB from "@novnc/novnc";
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import {
  ClipboardPaste,
  Eye,
  Hand,
  Loader2,
  Maximize,
  Minimize,
  RefreshCw,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserAdapter, RemoteSession } from "./adapter";
import { messages, type Locale } from "./i18n/index";

import {
  applyViewport,
  CONNECT_TIMEOUT_MS,
  formatLeaseClock,
  MAX_RECONNECT_ATTEMPTS,
  pinCanvasToContainer,
  QUALITY_PRESETS,
  reconnectDelayMs,
  WATCH_HEARTBEAT_MS,
  type PlayerQuality,
  type PlayerScale,
  type PlayerStatus,
} from "./remote-player-logic";

export {
  CONNECT_TIMEOUT_MS,
  formatLeaseClock,
  MAX_RECONNECT_ATTEMPTS,
  QUALITY_PRESETS,
  reconnectDelayMs,
  WATCH_HEARTBEAT_MS,
  type PlayerQuality,
  type PlayerScale,
  type PlayerStatus,
};

export function RemotePlayer({
  adapter,
  profileId,
  locale,
  session,
  leaseExpiresAt,
  viewerCount,
  heldByOther = false,
  onDisconnect,
  onReconnectSession,
  onLeaseExpired,
}: {
  adapter: BrowserAdapter;
  profileId: string;
  locale: Locale;
  session: RemoteSession;
  /** Control-lease expiry from the detail poll, when known. */
  leaseExpiresAt?: string | null;
  viewerCount?: number | null;
  /** Someone else holds the control lease (watch stays read-only). */
  heldByOther?: boolean;
  onDisconnect?: () => void;
  /** Fresh session for manual reconnect (tokens are short-lived). */
  onReconnectSession?: () => Promise<RemoteSession>;
  /** Fired once when the control lease countdown reaches zero. */
  onLeaseExpired?: () => void;
}) {
  const t = messages(locale);
  const mode = session.mode;
  const wrapRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const intentionalRef = useRef(false);
  const attemptRef = useRef(0);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [status, setStatus] = useState<PlayerStatus>("connecting");
  const [errorText, setErrorText] = useState("");
  const [quality, setQuality] = useState<PlayerQuality>("smooth");
  const [scale, setScale] = useState<PlayerScale>("fit");
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [leaseNow, setLeaseNow] = useState(() => Date.now());

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) clearTimeout(timer);
    timersRef.current = [];
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    timersRef.current.push(setTimeout(fn, ms));
  }, []);

  const connect = useCallback(() => {
    const screen = screenRef.current;
    if (!screen) return;
    intentionalRef.current = false;
    setErrorText("");
    try {
      rfbRef.current?.disconnect();
    } catch {
      // A half-open RFB may throw on disconnect; the new one replaces it.
    }
    rfbRef.current = null;
    screen.replaceChildren();
    let rfb: RFB;
    try {
      rfb = new RFB(screen, sessionRef.current.wsUrl, {
        viewOnly: sessionRef.current.mode === "watch",
        focusOnClick: sessionRef.current.mode === "control",
        showDotCursor: true,
        ...QUALITY_PRESETS[qualityRef.current],
      });
    } catch {
      setStatus("error");
      setErrorText(t.playerConnectFailed);
      return;
    }
    rfbRef.current = rfb;
    applyViewport(rfb, scaleRef.current);
    let connected = false;
    later(() => {
      if (rfbRef.current === rfb && !connected) {
        intentionalRef.current = true;
        try {
          rfb.disconnect();
        } catch {
          // Already gone.
        }
        if (rfbRef.current === rfb) rfbRef.current = null;
        setStatus("error");
        setErrorText(t.playerTimeout);
      }
    }, CONNECT_TIMEOUT_MS);
    rfb.addEventListener("connect", () => {
      if (rfbRef.current !== rfb) return;
      connected = true;
      attemptRef.current = 0;
      setStatus("connected");
      pinCanvasToContainer(screen, scaleRef.current === "stretch");
    });
    rfb.addEventListener("disconnect", () => {
      if (rfbRef.current !== rfb) return;
      rfbRef.current = null;
      if (intentionalRef.current) return;
      if (attemptRef.current >= MAX_RECONNECT_ATTEMPTS) {
        setStatus("error");
        setErrorText(t.playerConnectFailed);
        return;
      }
      setStatus("reconnecting");
      const delay = reconnectDelayMs(attemptRef.current);
      attemptRef.current += 1;
      later(() => connect(), delay);
    });
    rfb.addEventListener("clipboard", (event) => {
      if (sessionRef.current.mode !== "control") return;
      const text = event.detail?.text;
      if (typeof text === "string" && text) {
        // Permission failures are expected (no user gesture); the
        // remote clipboard simply stays remote in that case.
        void navigator.clipboard?.writeText(text).catch(() => {});
      }
    });
  }, [later, t]);

  // Initial connect; a new session object (mode switch, fresh
  // token) restarts the stream. Cleanup is a real disconnect.
  const sessionKey = `${session.mode}:${session.wsUrl}`;
  const connectRef = useRef(connect);
  connectRef.current = connect;
  useEffect(() => {
    attemptRef.current = 0;
    setStatus("connecting");
    connectRef.current();
    return () => {
      intentionalRef.current = true;
      clearTimers();
      try {
        rfbRef.current?.disconnect();
      } catch {
        // Already gone.
      }
      rfbRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  // Watch heartbeat: register as a watcher on entry, refresh every
  // 60s, stop on mode switch / unmount (cleanup).
  useEffect(() => {
    if (mode !== "watch") return;
    const beat = () => {
      void adapter.lease(profileId, "watch").catch(() => {});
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

  // Re-pin the stretch canvas after RFB relayouts (window resize).
  useEffect(() => {
    if (scale !== "stretch") return;
    const onResize = () =>
      pinCanvasToContainer(screenRef.current, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      pinCanvasToContainer(screenRef.current, false);
    };
  }, [scale]);

  const changeQuality = (next: PlayerQuality) => {
    setQuality(next);
    const rfb = rfbRef.current;
    if (rfb) {
      rfb.qualityLevel = QUALITY_PRESETS[next].qualityLevel;
      rfb.compressionLevel = QUALITY_PRESETS[next].compressionLevel;
    }
  };

  const changeScale = (next: PlayerScale) => {
    setScale(next);
    pinCanvasToContainer(screenRef.current, false);
    const rfb = rfbRef.current;
    if (rfb) applyViewport(rfb, next);
    if (next === "stretch") {
      // RFB lays the canvas out on the next frame after the flags flip.
      requestAnimationFrame(() =>
        pinCanvasToContainer(screenRef.current, true),
      );
    }
  };

  const manualReconnect = () => {
    attemptRef.current = 0;
    clearTimers();
    setStatus("connecting");
    if (onReconnectSession) {
      void onReconnectSession()
        .then((fresh) => {
          sessionRef.current = fresh;
          connect();
        })
        .catch(() => {
          setStatus("error");
          setErrorText(t.playerConnectFailed);
        });
    } else {
      connect();
    }
  };

  const disconnect = () => {
    intentionalRef.current = true;
    clearTimers();
    try {
      rfbRef.current?.disconnect();
    } catch {
      // Already gone.
    }
    rfbRef.current = null;
    setStatus("disconnected");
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
    const rfb = rfbRef.current;
    if (!rfb || mode !== "control") return;
    void navigator.clipboard
      ?.readText()
      .then((text) => {
        if (text) rfb.clipboardPasteFrom(text);
      })
      .catch(() => {
        // Clipboard permission denied: silent no-op by design.
      });
  };

  const leaseClock =
    mode === "control" && leaseExpiresAt
      ? formatLeaseClock(new Date(leaseExpiresAt).getTime() - leaseNow)
      : null;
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

  return (
    <div ref={wrapRef} className="flex h-full flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2">
        <Badge
          variant={mode === "control" ? "default" : "secondary"}
          className="tabular-nums"
        >
          {mode === "control" ? (
            <>
              <Hand /> {t.controllingBadge(leaseClock ?? undefined)}
            </>
          ) : (
            <>
              <Eye /> {t.watchingReadOnly}
            </>
          )}
        </Badge>
        {heldByOther && mode === "watch" && (
          <Badge variant="outline">{t.playerHeldByOther}</Badge>
        )}
        <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <span
            aria-hidden
            className={
              status === "connected"
                ? "size-1.5 shrink-0 rounded-full bg-[var(--vt-status-running)]"
                : status === "error"
                  ? "size-1.5 shrink-0 rounded-full bg-destructive"
                  : "size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
            }
          />
          {statusLabel}
        </span>
        {viewerCount != null && (
          <span className="flex items-center gap-1 text-[13px] text-muted-foreground">
            <Users className="size-3.5" />
            {t.playerViewers(viewerCount)}
          </span>
        )}
        <span className="flex-1" />
        <Select
          value={quality}
          onValueChange={(value) => changeQuality(value as PlayerQuality)}
        >
          <SelectTrigger
            size="sm"
            aria-label={t.playerQuality}
            className="w-24 bg-background"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="smooth">{t.playerQualitySmooth}</SelectItem>
            <SelectItem value="clear">{t.playerQualityClear}</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={scale}
          onValueChange={(value) => changeScale(value as PlayerScale)}
        >
          <SelectTrigger
            size="sm"
            aria-label={t.playerScale}
            className="w-24 bg-background"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="fit">{t.playerScaleFit}</SelectItem>
            <SelectItem value="original">{t.playerScaleOriginal}</SelectItem>
            <SelectItem value="stretch">{t.playerScaleStretch}</SelectItem>
          </SelectContent>
        </Select>
        {mode === "control" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={controlsDisabled}
            onClick={pasteFromClipboard}
          >
            <ClipboardPaste /> {t.playerPaste}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={toggleFullscreen}
        >
          {isFullscreen ? <Minimize /> : <Maximize />} {t.playerFullscreen}
        </Button>
        {(status === "reconnecting" ||
          status === "error" ||
          status === "disconnected") && (
          <Button type="button" size="sm" onClick={manualReconnect}>
            <RefreshCw /> {t.playerReconnect}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={disconnect}
        >
          <X /> {t.playerDisconnect}
        </Button>
      </div>
      <div
        className={`relative min-h-0 flex-1 bg-black ${
          scale === "original" ? "overflow-auto" : "overflow-hidden"
        }`}
      >
        <div ref={screenRef} className="h-full w-full [&>div]:h-full" />
        {status === "connecting" && (
          <Skeleton aria-hidden className="absolute inset-0 rounded-none" />
        )}
        {status === "reconnecting" && (
          <div className="absolute inset-x-0 top-3 flex justify-center">
            <span className="flex items-center gap-2 rounded-full border border-border bg-background/90 px-3 py-1.5 text-[13px]">
              <Loader2 className="size-3.5 animate-spin" />
              {t.playerReconnecting}
            </span>
          </div>
        )}
        {status === "error" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center">
            <p className="text-[15px] font-medium">
              {errorText || t.playerConnectFailed}
            </p>
            <Button type="button" onClick={manualReconnect}>
              <RefreshCw /> {t.playerReconnect}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
