import { describe, expect, test } from "bun:test";
import {
  buildKasmEmbedUrl,
  canvasSampleHasContent,
  clearEntitled,
  clipboardRequestAnswer,
  connectingMaskVisible,
  contentGateDecision,
  CONTENT_GATE_CAP_MS,
  directPasteMessage,
  discardPendingSession,
  dropReportFromKasmMessage,
  formatLeaseClock,
  frameReportDecision,
  isDirectPasteKey,
  kasmClipboardPasteMessage,
  kasmQualityMessage,
  kasmRefreshMessage,
  MAX_RECONNECT_ATTEMPTS,
  modeAfterControlExit,
  newWatcherId,
  nextNullLeasePolls,
  POST_PROMOTION_CHECK_DELAYS_MS,
  postPromotionRefreshDecision,
  promotePendingSession,
  QUALITY_PRESETS,
  reconnectAttemptReissues,
  reconnectDelayMs,
  reconnectOverlayMode,
  reissueFallbackMode,
  reissueMode,
  restoreLiveMode,
  sessionRequestDecision,
  sessionSwapKey,
  shouldExitControlView,
  shouldHoldLiveSession,
  STALE_CONTROL_NULL_LEASE_POLLS,
  statusFromKasmState,
  streamDisconnectEvent,
  streamRecoveredEvent,
  WATCH_HEARTBEAT_MS,
  withPendingConnected,
  withPendingSession,
  type SessionSwapState,
} from "../src/remote-player-logic";
import type { RemoteSession } from "../src/adapter";

const session = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  wsUrl: "ws://host/takeover/p1/websockify?mode=watch&token=tok",
  pageUrl:
    "/takeover/p1/vnc.html?autoconnect=true&resize=scale&view_only=true&path=takeover%2Fp1%2Fwebsockify%3Fmode%3Dwatch%26token%3Dtok&token=tok",
  mode: "watch",
  ...over,
});

describe("remote player helpers", () => {
  test("quality presets map smooth below clear", () => {
    expect(QUALITY_PRESETS.smooth.quality).toBeLessThan(
      QUALITY_PRESETS.clear.quality,
    );
    expect(QUALITY_PRESETS.smooth.frameRate).toBeLessThan(
      QUALITY_PRESETS.clear.frameRate,
    );
    expect(QUALITY_PRESETS.smooth.videoQuality).toBeLessThan(
      QUALITY_PRESETS.clear.videoQuality,
    );
    expect(QUALITY_PRESETS.smooth.dynamicQualityMax).toBe(5);
    expect(QUALITY_PRESETS.clear.dynamicQualityMax).toBe(9);
  });

  test("embed url sets shell-owned client settings and hides the control bar", () => {
    const url = buildKasmEmbedUrl(session(), "smooth", "fit");
    expect(url.startsWith("/takeover/p1/vnc.html?")).toBe(true);
    expect(url).toContain("view_only=true");
    // Watch sessions get a fully transparent server cursor, so
    // the client's dot-cursor fallback must be on or the local
    // pointer disappears over the canvas.
    expect(url).toContain("show_dot=true");
    // Watch is view-only: both clipboard directions stay off,
    // matching the shell discarding clipboardrx outside control
    // mode.
    expect(url).toContain("clipboard_up=false");
    expect(url).toContain("clipboard_down=false");
    expect(url).toContain("quality=4");
    expect(url).toContain("framerate=15");
    expect(url).toContain("resize=scale");
    expect(url).not.toContain("show_control_bar");
    expect(url).not.toContain("viewOnly");
    // The token-scoped websocket path survives for the client.
    expect(url).toContain("token%3Dtok");
    // The page URL's `path` setting survives verbatim: the
    // Kasm client reads it from the framed URL's query to
    // build its WebSocket URL, so dropping it would send the
    // socket to the server root's default `websockify`.
    expect(url).toContain(
      "path=takeover%2Fp1%2Fwebsockify%3Fmode%3Dwatch%26token%3Dtok",
    );
  });

  test("embed url carries the console locale for the client", () => {
    expect(buildKasmEmbedUrl(session(), "smooth", "fit", "zh-CN")).toContain(
      "lang=zh_CN",
    );
    expect(buildKasmEmbedUrl(session(), "smooth", "fit", "zh-TW")).toContain(
      "lang=zh_TW",
    );
    expect(buildKasmEmbedUrl(session(), "smooth", "fit", "ja")).toContain(
      "lang=ja",
    );
    expect(buildKasmEmbedUrl(session(), "smooth", "fit")).not.toContain(
      "lang=",
    );
  });

  test("embed url for control clear session", () => {
    const url = buildKasmEmbedUrl(
      session({ mode: "control" }),
      "clear",
      "original",
    );
    expect(url).toContain("view_only=false");
    // Control sessions receive the real server cursor; the dot
    // fallback is pinned off so the framed URL is deterministic.
    expect(url).toContain("show_dot=false");
    // The framed client defaults both clipboard directions off
    // when its control bar is hidden, and its clipboardsnd
    // handler is gated on clipboardUp — a control session must
    // enable both or the shell's Paste is silently dropped and
    // no clipboardrx ever reaches the shell.
    expect(url).toContain("clipboard_up=true");
    expect(url).toContain("clipboard_down=true");
    expect(url).toContain("quality=8");
    expect(url).toContain("resize=off");
  });

  test("clear entitlement falls back to the tier for older adapters", () => {
    expect(clearEntitled(session({ qualityTier: "smooth" }))).toBe(false);
    expect(clearEntitled(session({ qualityTier: "clear" }))).toBe(true);
    expect(clearEntitled(session())).toBe(true);
    expect(
      clearEntitled(
        session({ qualityTier: "clear", clearQualityEntitled: false }),
      ),
    ).toBe(false);
  });

  test("quality message drives the framed client postMessage seam", () => {
    expect(kasmQualityMessage("smooth")).toEqual({
      action: "setvideoquality",
      qualityLevel: 1,
      frameRate: 15,
    });
    expect(kasmQualityMessage("clear").qualityLevel).toBe(3);
  });

  test("refresh message asks the framed client for a full frame (ADR-0051)", () => {
    expect(kasmRefreshMessage()).toEqual({ action: "refresh" });
  });

  test("direct paste message carries the text for the client", () => {
    expect(kasmClipboardPasteMessage("hello")).toEqual({
      action: "clipboardpaste",
      value: "hello",
    });
  });

  test("direct paste shortcut is Ctrl+V in control mode only", () => {
    const key = { key: "v", ctrlKey: true, metaKey: false };
    expect(isDirectPasteKey({ mode: "control", ...key })).toBe(true);
    // Caps/shift spelling of the same key still counts.
    expect(
      isDirectPasteKey({ mode: "control", ...key, key: "V" }),
    ).toBe(true);
    // Watch mode never intercepts: no input goes up from a
    // watcher.
    expect(isDirectPasteKey({ mode: "watch", ...key })).toBe(false);
    // Cmd+V is left alone — the remote is driven with Ctrl
    // shortcuts, and a local Cmd+V keeps its local meaning.
    expect(
      isDirectPasteKey({
        mode: "control",
        key: "v",
        ctrlKey: false,
        metaKey: true,
      }),
    ).toBe(false);
    expect(
      isDirectPasteKey({ mode: "control", ...key, metaKey: true }),
    ).toBe(false);
    // Plain V and other Ctrl chords are not the shortcut.
    expect(
      isDirectPasteKey({
        mode: "control",
        key: "v",
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      isDirectPasteKey({ mode: "control", ...key, key: "c" }),
    ).toBe(false);
  });

  test("direct paste posts only for a non-empty clipboard read", () => {
    expect(directPasteMessage("copied text")).toEqual({
      action: "clipboardpaste",
      value: "copied text",
    });
    // Empty read and rejected read (null) fall through: no
    // message, the keystroke stays a plain remote Ctrl+V.
    expect(directPasteMessage("")).toBeNull();
    expect(directPasteMessage(null)).toBeNull();
  });

  test("clipboard request answer always posts, empty without text", () => {
    // The client is holding a Ctrl+V it intercepted inside
    // the frame; the answer is what releases it, so unlike
    // the parent-posture directPasteMessage it never
    // withholds the message.
    expect(clipboardRequestAnswer("copied text")).toEqual({
      action: "clipboardres",
      value: "copied text",
    });
    // An empty read and a rejected read (null) both answer
    // with an empty value: the client releases the held
    // keystroke as a plain Ctrl+V against the remote
    // clipboard instead of waiting out its timeout.
    expect(clipboardRequestAnswer("")).toEqual({
      action: "clipboardres",
      value: "",
    });
    expect(clipboardRequestAnswer(null)).toEqual({
      action: "clipboardres",
      value: "",
    });
  });

  test("kasm connection states map to shell statuses", () => {
    expect(statusFromKasmState("connected")).toBe("connected");
    expect(statusFromKasmState("reconnecting")).toBe("reconnecting");
    expect(statusFromKasmState("connecting")).toBe("connecting");
    expect(statusFromKasmState("disconnected")).toBe("disconnected");
    expect(statusFromKasmState("bogus")).toBeNull();
  });

  test("reconnect overlay: mask only for shell-owned recovery", () => {
    // Client inside its own attempts: a hint, never the mask.
    expect(
      reconnectOverlayMode({ status: "reconnecting", owner: "client" }),
    ).toBe("hint");
    // Shell loop owns recovery: the opaque mask.
    expect(
      reconnectOverlayMode({ status: "reconnecting", owner: "shell" }),
    ).toBe("mask");
    // Every other status leaves the picture alone either way.
    for (const status of ["connecting", "connected", "disconnected", "error"] as const) {
      expect(reconnectOverlayMode({ status, owner: "client" })).toBe("none");
      expect(reconnectOverlayMode({ status, owner: "shell" })).toBe("none");
    }
  });

  test("drop reports parse defensively", () => {
    expect(
      dropReportFromKasmMessage({
        reason: "Connection closed",
        code: 1006,
        clean: false,
        attempt: 2,
        autoReconnect: true,
      }),
    ).toEqual({
      reason: "Connection closed",
      code: 1006,
      clean: false,
      attempt: 2,
      autoReconnect: true,
    });
    // Absent fields stay null/false, never invented.
    expect(dropReportFromKasmMessage({})).toEqual({
      reason: null,
      code: null,
      clean: false,
      attempt: null,
      autoReconnect: false,
    });
    expect(dropReportFromKasmMessage(null)).toBeNull();
    expect(dropReportFromKasmMessage("drop")).toBeNull();
    expect(dropReportFromKasmMessage(42)).toBeNull();
  });

  test("stream events carry only what the client provided", () => {
    const withDrop = streamDisconnectEvent({
      drop: {
        reason: "Connection closed",
        code: 1006,
        clean: false,
        attempt: 1,
        autoReconnect: true,
      },
      secondsConnected: 812.6,
      attempt: 1,
      autoReconnect: true,
    });
    expect(withDrop).toEqual({
      kind: "streamDisconnect",
      status: "error",
      detail: {
        attempt: 1,
        autoReconnect: true,
        reason: "Connection closed",
        code: 1006,
        clean: false,
        secondsConnected: 813,
      },
    });
    // Older client (no report): reason/code/clean are absent.
    const withoutDrop = streamDisconnectEvent({
      drop: null,
      secondsConnected: null,
      attempt: 1,
      autoReconnect: true,
    });
    expect(withoutDrop.detail).toEqual({ attempt: 1, autoReconnect: true });

    expect(
      streamRecoveredEvent({
        recoveredBy: "client",
        downSeconds: 7.4,
        clientAttempt: 1,
        shellAttempts: 0,
      }),
    ).toEqual({
      kind: "streamRecovered",
      status: "ok",
      detail: {
        recoveredBy: "client",
        downSeconds: 7,
        shellAttempts: 0,
        clientAttempt: 1,
      },
    });
    expect(
      streamRecoveredEvent({
        recoveredBy: "shell",
        downSeconds: 40,
        clientAttempt: null,
        shellAttempts: 3,
      }).detail,
    ).toEqual({ recoveredBy: "shell", downSeconds: 40, shellAttempts: 3 });
  });

  test("reconnect backoff grows exponentially and caps", () => {
    expect(reconnectDelayMs(0)).toBe(1000);
    expect(reconnectDelayMs(1)).toBe(2000);
    expect(reconnectDelayMs(2)).toBe(4000);
    expect(reconnectDelayMs(20)).toBe(15000);
  });

  test("lease clock formats mm:ss and clamps negatives", () => {
    expect(formatLeaseClock(0)).toBe("00:00");
    expect(formatLeaseClock(-5000)).toBe("00:00");
    expect(formatLeaseClock(61000)).toBe("01:01");
    expect(formatLeaseClock(10 * 60 * 1000)).toBe("10:00");
    expect(formatLeaseClock(65 * 60 * 1000)).toBe("65:00");
  });
});

describe("stale control view detection", () => {
  test("null-lease poll counter increments on absence, resets on presence", () => {
    expect(nextNullLeasePolls(0, false)).toBe(1);
    expect(nextNullLeasePolls(1, false)).toBe(2);
    expect(nextNullLeasePolls(7, false)).toBe(8);
    expect(nextNullLeasePolls(7, true)).toBe(0);
    expect(nextNullLeasePolls(0, true)).toBe(0);
  });

  test("one no-lease poll is not enough to exit the control view", () => {
    // A single flaky status read must not kick a real controller.
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: false,
        consecutiveNullLeasePolls: STALE_CONTROL_NULL_LEASE_POLLS - 1,
      }),
    ).toBe(false);
  });

  test("consecutive no-lease polls exit the control view", () => {
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: false,
        consecutiveNullLeasePolls: STALE_CONTROL_NULL_LEASE_POLLS,
      }),
    ).toBe(true);
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: false,
        consecutiveNullLeasePolls: STALE_CONTROL_NULL_LEASE_POLLS + 3,
      }),
    ).toBe(true);
  });

  test("a present lease never exits, whatever the counter says", () => {
    expect(
      shouldExitControlView({
        liveMode: "control",
        leasePresent: true,
        consecutiveNullLeasePolls: 99,
      }),
    ).toBe(false);
  });

  test("watch and idle views never exit", () => {
    for (const liveMode of ["watch", null] as const) {
      expect(
        shouldExitControlView({
          liveMode,
          leasePresent: false,
          consecutiveNullLeasePolls: 99,
        }),
      ).toBe(false);
    }
  });

  test("cold mount restores control for a self-held human lease", () => {
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "human",
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("control");
  });

  test("cold mount explicit ?live= wins over the lease guess", () => {
    expect(
      restoreLiveMode({
        wanted: "watch",
        leaseHolderType: "human",
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
    expect(
      restoreLiveMode({
        wanted: "control",
        leaseHolderType: null,
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("control");
  });

  test("cold mount without a human lease enters watch (ADR-0041)", () => {
    // Opening the detail page of a running profile shows the
    // picture directly; watch is view-only, so an automation lease
    // or no lease at all both land in watch.
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "automation",
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: null,
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: undefined,
        hadLiveSession: false,
        restoreAttempted: false,
      }),
    ).toBe("watch");
  });

  test("the watch fallback never undoes a deliberate exit", () => {
    // Disconnect drops the live session mid-mount; the fallback
    // must not re-enter watch on the next poll (ADR-0014 guards
    // cover the fallback too, not just the control restore).
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: null,
        hadLiveSession: true,
        restoreAttempted: false,
      }),
    ).toBeNull();
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: null,
        hadLiveSession: false,
        restoreAttempted: true,
      }),
    ).toBeNull();
  });

  test("no restore after a live session existed in this mount (ADR-0014)", () => {
    // The Return to AI regression: the release drops the live
    // session while the polled detail still shows the just-freed
    // lease; restoring here re-issues a control session, whose
    // issuance re-acquires the lease and undoes the release.
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "human",
        hadLiveSession: true,
        restoreAttempted: false,
      }),
    ).toBeNull();
    expect(
      restoreLiveMode({
        wanted: "control",
        leaseHolderType: "human",
        hadLiveSession: true,
        restoreAttempted: false,
      }),
    ).toBeNull();
  });

  test("restore is attempted at most once per mount", () => {
    expect(
      restoreLiveMode({
        wanted: null,
        leaseHolderType: "human",
        hadLiveSession: false,
        restoreAttempted: true,
      }),
    ).toBeNull();
  });
});

describe("live session state model (ADR-0042)", () => {
  test("every control exit lands in watch, never in a disconnect", () => {
    // Return to AI, lease expiry and the stale-view exit all
    // keep the user looking at the screen: the landing is a
    // watch session on the same live view.
    for (const reason of [
      "return-to-ai",
      "lease-expired",
      "lease-lost",
    ] as const) {
      expect(modeAfterControlExit(reason)).toBe("watch");
    }
  });

  test("a dropped session re-issues in its own mode", () => {
    expect(
      reissueMode({ currentMode: "watch", deliberateControlExit: false }),
    ).toBe("watch");
    expect(
      reissueMode({ currentMode: "control", deliberateControlExit: false }),
    ).toBe("control");
  });

  test("a deliberate control exit is never resurrected by a reconnect", () => {
    // ADR-0014: after Return to AI / expiry / Disconnect,
    // re-issuing a control session would re-acquire the lease
    // and silently undo the exit. The reconnect degrades to
    // watch instead.
    expect(
      reissueMode({ currentMode: "control", deliberateControlExit: true }),
    ).toBe("watch");
    expect(
      reissueMode({ currentMode: "watch", deliberateControlExit: true }),
    ).toBe("watch");
  });

  test("a failed control re-issuance falls back to watch", () => {
    // The lease may have moved to another holder while the
    // connection was down; watch needs no lease, so the
    // fallback keeps the picture instead of disconnecting.
    expect(reissueFallbackMode("control")).toBe("watch");
    expect(reissueFallbackMode("watch")).toBeNull();
  });

  test("reconnect escalates to a fresh host-issued session periodically", () => {
    // Same-session frame remounts come first; every
    // MAX_RECONNECT_ATTEMPTS-th failure re-issues through the
    // host so a stale token cannot loop forever. Attempts
    // never run out — there is no settled error state.
    expect(reconnectAttemptReissues(1, true)).toBe(false);
    expect(reconnectAttemptReissues(MAX_RECONNECT_ATTEMPTS - 1, true)).toBe(
      false,
    );
    expect(reconnectAttemptReissues(MAX_RECONNECT_ATTEMPTS, true)).toBe(true);
    expect(reconnectAttemptReissues(2 * MAX_RECONNECT_ATTEMPTS, true)).toBe(
      true,
    );
    expect(reconnectAttemptReissues(0, true)).toBe(false);
    // Without a host there is nothing to escalate to.
    expect(reconnectAttemptReissues(MAX_RECONNECT_ATTEMPTS, false)).toBe(
      false,
    );
  });

  test("the page holds a live session while a running profile is open", () => {
    expect(
      shouldHoldLiveSession({
        hasLiveSession: false,
        profileRunning: true,
        explicitDisconnect: false,
      }),
    ).toBe(true);
    expect(
      shouldHoldLiveSession({
        hasLiveSession: true,
        profileRunning: true,
        explicitDisconnect: false,
      }),
    ).toBe(false);
  });

  test("explicit Disconnect is a settled no-live state", () => {
    expect(
      shouldHoldLiveSession({
        hasLiveSession: false,
        profileRunning: true,
        explicitDisconnect: true,
      }),
    ).toBe(false);
  });

  test("a profile that is not running holds no live session", () => {
    expect(
      shouldHoldLiveSession({
        hasLiveSession: false,
        profileRunning: false,
        explicitDisconnect: false,
      }),
    ).toBe(false);
  });
});

describe("watch presence", () => {
  test("heartbeat period stays well inside the 90s watcher window", () => {
    // Server watcher liveness is 90s in both editions; the beat
    // must land at least twice per window or the count flaps to 0.
    expect(WATCH_HEARTBEAT_MS).toBeLessThan(45_000);
  });

  test("watcher ids are unique per player instance and key-safe", () => {
    const a = newWatcherId();
    const b = newWatcherId();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(/^[A-Za-z0-9_-]+$/.test(a)).toBe(true);
  });
});

describe("double-buffered mode switch", () => {
  const watch = session();
  const watchFresh = session({
    pageUrl: "/takeover/p1/vnc.html?token=fresh-watch",
  });
  const control = session({
    mode: "control",
    pageUrl: "/takeover/p1/vnc.html?token=control-1",
  });
  const controlFresh = session({
    mode: "control",
    pageUrl: "/takeover/p1/vnc.html?token=control-2",
  });
  const idle: SessionSwapState = {
    liveKey: sessionSwapKey(watch),
    liveMode: "watch",
    pendingKey: null,
    pendingMode: null,
    pendingConnected: false,
  };

  test("swap key identity is mode plus page URL (the token rides in it)", () => {
    expect(sessionSwapKey(watch)).not.toBe(sessionSwapKey(watchFresh));
    expect(sessionSwapKey(watch)).not.toBe(sessionSwapKey(control));
    expect(sessionSwapKey(control)).toBe(sessionSwapKey({ ...control }));
  });

  test("the session already on screen is ignored", () => {
    expect(sessionRequestDecision(idle, watch)).toBe("ignore");
  });

  test("an echo of the session already loading underneath is ignored", () => {
    const buffering = withPendingSession(idle, control);
    expect(sessionRequestDecision(buffering, control)).toBe("ignore");
  });

  test("a mode switch buffers underneath the live picture", () => {
    expect(sessionRequestDecision(idle, control)).toBe("buffer");
    const inControl: SessionSwapState = {
      liveKey: sessionSwapKey(control),
      liveMode: "control",
      pendingKey: null,
      pendingMode: null,
      pendingConnected: false,
    };
    expect(sessionRequestDecision(inControl, watch)).toBe("buffer");
  });

  test("a same-mode re-issuance replaces the live frame in place", () => {
    expect(sessionRequestDecision(idle, watchFresh)).toBe("replace-live");
    const inControl: SessionSwapState = {
      liveKey: sessionSwapKey(control),
      liveMode: "control",
      pendingKey: null,
      pendingMode: null,
      pendingConnected: false,
    };
    expect(sessionRequestDecision(inControl, controlFresh)).toBe(
      "replace-live",
    );
  });

  test("buffering supersedes a pending session that never landed", () => {
    const first = withPendingSession(idle, control);
    const second = withPendingSession(first, controlFresh);
    expect(second.pendingKey).toBe(sessionSwapKey(controlFresh));
    expect(second.pendingMode).toBe("control");
    expect(second.liveKey).toBe(idle.liveKey);
  });

  test("promotion moves the pending session live and clears the buffer", () => {
    const promoted = promotePendingSession(withPendingSession(idle, control));
    expect(promoted.liveKey).toBe(sessionSwapKey(control));
    expect(promoted.liveMode).toBe("control");
    expect(promoted.pendingKey).toBeNull();
    expect(promoted.pendingMode).toBeNull();
  });

  test("promotion without a pending session is a no-op", () => {
    expect(promotePendingSession(idle)).toBe(idle);
  });

  test("discarding clears only the pending session", () => {
    const cleared = discardPendingSession(withPendingSession(idle, control));
    expect(cleared.pendingKey).toBeNull();
    expect(cleared.liveKey).toBe(idle.liveKey);
    expect(cleared.liveMode).toBe("watch");
  });

  test("a connected pending frame arms the content gate, never promotes", () => {
    const buffering = withPendingSession(idle, control);
    expect(
      frameReportDecision(buffering, sessionSwapKey(control), "connected"),
    ).toBe("await-content");
  });

  test("a repeat connected report while the gate is armed changes nothing", () => {
    const armed = withPendingConnected(withPendingSession(idle, control));
    expect(armed.pendingConnected).toBe(true);
    expect(
      frameReportDecision(armed, sessionSwapKey(control), "connected"),
    ).toBe("ignore");
  });

  test("arming the gate without a pending session is a no-op", () => {
    expect(withPendingConnected(idle)).toBe(idle);
  });

  test("promotion and discard both reset the gate", () => {
    const armed = withPendingConnected(withPendingSession(idle, control));
    const promoted = promotePendingSession(armed);
    expect(promoted.pendingConnected).toBe(false);
    const cleared = discardPendingSession(armed);
    expect(cleared.pendingConnected).toBe(false);
    expect(cleared.pendingKey).toBeNull();
  });

  test("a disconnect while the gate is armed still discards the pending frame", () => {
    const armed = withPendingConnected(withPendingSession(idle, control));
    expect(
      frameReportDecision(armed, sessionSwapKey(control), "disconnected"),
    ).toBe("discard-pending");
  });

  test("a disconnected pending frame is discarded, the live one untouched", () => {
    const buffering = withPendingSession(idle, control);
    expect(
      frameReportDecision(buffering, sessionSwapKey(control), "disconnected"),
    ).toBe("discard-pending");
  });

  test("intermediate pending reports change nothing", () => {
    const buffering = withPendingSession(idle, control);
    expect(
      frameReportDecision(buffering, sessionSwapKey(control), "connecting"),
    ).toBe("ignore");
    expect(
      frameReportDecision(buffering, sessionSwapKey(control), "reconnecting"),
    ).toBe("ignore");
  });

  test("live frame reports run the ordinary lifecycle", () => {
    const buffering = withPendingSession(idle, control);
    expect(
      frameReportDecision(buffering, sessionSwapKey(watch), "connected"),
    ).toBe("live");
    expect(
      frameReportDecision(buffering, sessionSwapKey(watch), "disconnected"),
    ).toBe("live");
  });

  test("reports from a superseded frame are ignored", () => {
    const buffering = withPendingSession(idle, control);
    expect(
      frameReportDecision(buffering, sessionSwapKey(controlFresh), "connected"),
    ).toBe("ignore");
  });

  test("the connecting mask shows only with no buffered switch", () => {
    expect(
      connectingMaskVisible({ status: "connecting", swapPending: false }),
    ).toBe(true);
    expect(
      connectingMaskVisible({ status: "connecting", swapPending: true }),
    ).toBe(false);
    expect(
      connectingMaskVisible({ status: "connected", swapPending: false }),
    ).toBe(false);
    expect(
      connectingMaskVisible({ status: "reconnecting", swapPending: false }),
    ).toBe(false);
  });
});

describe("content gate (ADR-0050)", () => {
  /** A w*h RGBA grid filled by a per-pixel painter. */
  const grid = (
    w: number,
    h: number,
    paint: (x: number, y: number) => [number, number, number, number],
  ): number[] => {
    const out: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) out.push(...paint(x, y));
    }
    return out;
  };

  test("a fresh canvas (uniform transparent black) has no content", () => {
    expect(canvasSampleHasContent(grid(4, 4, () => [0, 0, 0, 0]))).toBe(
      false,
    );
  });

  test("a uniform opaque black canvas has no content", () => {
    expect(canvasSampleHasContent(grid(4, 4, () => [0, 0, 0, 255]))).toBe(
      false,
    );
  });

  test("an empty sample has no content", () => {
    expect(canvasSampleHasContent([])).toBe(false);
  });

  test("a desktop with any bright surface has content", () => {
    const pixels = grid(4, 4, (x, y) =>
      x === 3 && y === 3 ? [240, 240, 240, 255] : [10, 10, 12, 255],
    );
    expect(canvasSampleHasContent(pixels)).toBe(true);
  });

  test("a dark but textured surface has content on variance alone", () => {
    const pixels = grid(4, 4, (x) =>
      x % 2 === 0 ? [8, 8, 8, 255] : [40, 42, 44, 255],
    );
    expect(canvasSampleHasContent(pixels)).toBe(true);
  });

  test("a uniform mid-bright surface counts as content (it is not the pre-frame canvas)", () => {
    expect(
      canvasSampleHasContent(grid(4, 4, () => [120, 120, 120, 255])),
    ).toBe(true);
  });

  test("near-uniform darkness stays blank (sensor noise is not a picture)", () => {
    const pixels = grid(4, 4, (x, y) =>
      (x + y) % 2 === 0 ? [12, 12, 12, 255] : [20, 20, 20, 255],
    );
    expect(canvasSampleHasContent(pixels)).toBe(false);
  });

  test("content promotes at once, however long the wait", () => {
    expect(contentGateDecision({ verdict: "content", waitedMs: 0 })).toBe(
      "promote",
    );
    expect(
      contentGateDecision({ verdict: "content", waitedMs: 60_000 }),
    ).toBe("promote");
  });

  test("blank waits until the cap, then promotes (a black desktop must land)", () => {
    expect(contentGateDecision({ verdict: "blank", waitedMs: 0 })).toBe(
      "wait",
    );
    expect(
      contentGateDecision({
        verdict: "blank",
        waitedMs: CONTENT_GATE_CAP_MS - 1,
      }),
    ).toBe("wait");
    expect(
      contentGateDecision({
        verdict: "blank",
        waitedMs: CONTENT_GATE_CAP_MS,
      }),
    ).toBe("promote");
  });

  test("an unreadable canvas promotes (the gate degrades to the connect report)", () => {
    expect(
      contentGateDecision({ verdict: "unavailable", waitedMs: 0 }),
    ).toBe("promote");
  });
});

describe("post-promotion verification (ADR-0052)", () => {
  test("a painted canvas ends the checks at once", () => {
    expect(
      postPromotionRefreshDecision({ verdict: "content", checkIndex: 0 }),
    ).toBe("done");
    expect(
      postPromotionRefreshDecision({
        verdict: "content",
        checkIndex: POST_PROMOTION_CHECK_DELAYS_MS.length - 1,
      }),
    ).toBe("done");
  });

  test("an unreadable canvas ends the checks (no blind refreshes)", () => {
    expect(
      postPromotionRefreshDecision({ verdict: "unavailable", checkIndex: 0 }),
    ).toBe("done");
  });

  test("a blank canvas refreshes while checks remain", () => {
    for (
      let i = 0;
      i < POST_PROMOTION_CHECK_DELAYS_MS.length - 1;
      i++
    ) {
      expect(
        postPromotionRefreshDecision({ verdict: "blank", checkIndex: i }),
      ).toBe("refresh");
    }
  });

  test("a blank canvas on the last check is left alone (the desktop may be black)", () => {
    expect(
      postPromotionRefreshDecision({
        verdict: "blank",
        checkIndex: POST_PROMOTION_CHECK_DELAYS_MS.length - 1,
      }),
    ).toBe("done");
  });
});
