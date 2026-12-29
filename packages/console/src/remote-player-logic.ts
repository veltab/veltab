/**
 * Pure logic for the remote player (no DOM or KasmVNC runtime
 * imports, so it can be unit-tested outside a browser).
 *
 * The player shell embeds the KasmVNC web client in an iframe
 * (served by the gateway over the token-scoped takeover route)
 * and drives it through the client's own seams, verified against
 * the KasmVNC 1.4.0 client bundle:
 *  - URL settings on the framed page: autoconnect, view_only,
 *    resize, quality, dynamic_quality_min/max, framerate,
 *    compression, video_quality. Omitting `show_control_bar`
 *    hides the client's own control bar entirely.
 *  - postMessage parent -> client: "setvideoquality"
 *    ({qualityLevel, frameRate}), "resize" ({value}),
 *    "clipboardsnd" ({value}), "clipboardpaste" ({value}),
 *    "clipboardres" ({value}), "refresh" (the client answers
 *    with its own full framebuffer refresh request),
 *    "terminate".
 *  - postMessage client -> parent: "connection_state",
 *    "clipboardrx", "clipboardreq", "fullscreen",
 *    "disconnectrx", "stream_disconnect" (newer client builds:
 *    the client's own report of an established-stream drop,
 *    with its close reason/code — see dropReportFromKasmMessage).
 *
 * Server-side enforcement is separate and stronger: watch
 * sessions are proxied to the read-only Kasm user, and a smooth
 * tier session runs with client override disabled on the server,
 * so these client presets can never raise quality above the
 * server cap (see docs/adr/0007-kasmvnc-player.md).
 */
import type { RemoteSession, StreamEventInput } from "./adapter";

export type PlayerQuality = "smooth" | "clear";
export type PlayerScale = "fit" | "original" | "stretch";
export type PlayerStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error"
  | "disconnected";

/**
 * KasmVNC client presets per quality tier. quality is the
 * 0..9 JPEG quality setting, videoQuality the client's
 * 0..4 video_quality level (0 static, 1 low, 2 medium, 3 high),
 * frameRate the fps request. On a smooth-tier server these are
 * requests the server clamps/ignores; on a clear-tier server
 * they are the shell's smooth/clear switch.
 */
export const QUALITY_PRESETS: Record<
  PlayerQuality,
  {
    quality: number;
    dynamicQualityMin: number;
    dynamicQualityMax: number;
    videoQuality: number;
    frameRate: number;
    compression: number;
  }
> = {
  smooth: {
    quality: 4,
    dynamicQualityMin: 3,
    dynamicQualityMax: 5,
    videoQuality: 1,
    frameRate: 15,
    compression: 2,
  },
  clear: {
    quality: 8,
    dynamicQualityMin: 7,
    dynamicQualityMax: 9,
    videoQuality: 3,
    frameRate: 60,
    compression: 0,
  },
};

export const CONNECT_TIMEOUT_MS = 15000;
export const MAX_RECONNECT_ATTEMPTS = 5;
/**
 * Watch heartbeat period. Must stay well under the server's
 * watcher liveness window (90s in both editions): at 60s the
 * beat and the window raced and the viewer count flapped to 0
 * between beats. 20s keeps three beats inside every window.
 */
export const WATCH_HEARTBEAT_MS = 20 * 1000;

/**
 * One watcher id per player instance (window/tab), generated
 * once and reused for every heartbeat of that instance, so the
 * server counts — and meters — each real stream separately
 * instead of collapsing all of an account's windows into one
 * watcher entry.
 */
export function newWatcherId(): string {
  const cryptoRef = (
    globalThis as { crypto?: { randomUUID?: () => string } }
  ).crypto;
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID();
  return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Exponential backoff for auto-reconnect: 1s, 2s, 4s, … capped. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attempt), 15000);
}

/** mm:ss lease clock; minutes may exceed 59 for long leases. */
export function formatLeaseClock(msLeft: number): string {
  const totalSeconds = Math.max(0, Math.floor(msLeft / 1000));
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(
    totalSeconds % 60,
  ).padStart(2, "0")}`;
}

/**
 * Consecutive detail polls that must agree "no lease exists at
 * all" before a control-mode live view is treated as stale. The
 * player's top bar is driven by the local live session while the
 * takeover card reads the polled lease; a release that happens
 * outside the player (API/admin release, another window) never
 * touches this window's session, so the poll is the only way the
 * top bar learns the lease is gone. Two polls, not one: a single
 * flaky status read (a node briefly reporting "unknown", a DO
 * status hiccup) must not kick a legitimate controller out of
 * the control view — and the cost of a false exit is low anyway
 * (the server lease survives; watch mode offers take-over-here).
 */
export const STALE_CONTROL_NULL_LEASE_POLLS = 2;

/** Advance the consecutive no-lease poll counter by one poll. */
export function nextNullLeasePolls(
  current: number,
  leasePresent: boolean,
): number {
  return leasePresent ? 0 : current + 1;
}

/**
 * Whether a control-mode live view no longer matches reality:
 * the server says no lease exists, and has said so for
 * STALE_CONTROL_NULL_LEASE_POLLS consecutive polls.
 */
export function shouldExitControlView(input: {
  liveMode: "watch" | "control" | null;
  leasePresent: boolean;
  consecutiveNullLeasePolls: number;
}): boolean {
  return (
    input.liveMode === "control" &&
    !input.leasePresent &&
    input.consecutiveNullLeasePolls >= STALE_CONTROL_NULL_LEASE_POLLS
  );
}

/**
 * Whether the detail view should auto-enter a live session on
 * mount, and in which mode. Opening the detail page of a running
 * profile lands directly in the live view — the picture is just
 * there, no Watch click first (ADR-0041). The mode on a cold
 * mount: an explicit ?live= mode wins (pop-out windows); a human
 * lease still held by this account means the user was controlling
 * before a page refresh, so re-enter control; otherwise enter
 * watch, which is view-only and never disturbs automation or a
 * lease held by anyone else.
 *
 * It must only ever fire on a cold mount. Once a live session has
 * existed in this mount (hadLiveSession), dropping it is always a
 * deliberate exit — Return to AI, Disconnect, lease expiry — and
 * the still-stale detail poll can keep showing the just-released
 * lease for a few seconds. Restoring on that stale read re-issues
 * a control session, and session issuance re-acquires the lease,
 * silently undoing the release (production-verified 2026-12-15:
 * Return to AI released at T, the restore effect re-acquired at
 * T+122 ms because the intermediate render had live=null with the
 * pre-release lease still in detail). See ADR-0014. The same
 * guards keep a manual Disconnect final: the watch fallback never
 * re-enters within the mount, and a failed entry attempt is not
 * retried (restoreAttempted is latched before the attempt).
 */
export function restoreLiveMode(input: {
  wanted: string | null;
  leaseHolderType: string | null | undefined;
  hadLiveSession: boolean;
  restoreAttempted: boolean;
}): "watch" | "control" | null {
  if (input.restoreAttempted || input.hadLiveSession) return null;
  if (input.wanted === "control" || input.wanted === "watch")
    return input.wanted;
  return input.leaseHolderType === "human" ? "control" : "watch";
}

/**
 * The live-session state model (ADR-0042): while the detail
 * page is open on a running profile the live view is
 * effectively always on — watch by default, control during a
 * takeover. There is no settled disconnected state: the only
 * paths to no-live are an explicit Disconnect (latched until
 * the user re-enters manually), the profile stopping, and
 * leaving the page. The decisions below pin the transitions
 * that keep every other exit connected.
 */

/** Why the control view is being left. */
export type ControlExitReason =
  | "return-to-ai"
  | "lease-expired"
  | "lease-lost";

/**
 * The mode the live view lands in after the control view is
 * left, for every exit reason: Return to AI hands the profile
 * back, lease expiry ends control by timeout, and the
 * stale-view backstop found the lease already gone. All three
 * land in watch — the view stays connected, watch never
 * touches the lease, and ADR-0014 forbids re-issuing a
 * control session on the back of a release or expiry, because
 * control issuance re-acquires the lease and would silently
 * undo the exit.
 */
export function modeAfterControlExit(
  _reason: ControlExitReason,
): "watch" {
  return "watch";
}

/**
 * The mode a reconnect may re-issue for the current session.
 * A dropped control session may be re-issued as control only
 * while control was never deliberately exited in this mount:
 * Return to AI, lease expiry, the stale-view exit and
 * Disconnect all latch the deliberate exit, and re-issuing
 * control afterwards would re-acquire the lease and undo the
 * exit (ADR-0014). Anything else degrades to watch, which is
 * always safe — it never touches the lease.
 */
export function reissueMode(input: {
  currentMode: "watch" | "control";
  deliberateControlExit: boolean;
}): "watch" | "control" {
  if (input.deliberateControlExit) return "watch";
  return input.currentMode;
}

/**
 * The fallback after a failed session re-issuance: control
 * degrades to watch (the lease may have moved to another
 * holder meanwhile; watch needs no lease and keeps the user
 * looking at the screen). Watch has no further fallback —
 * the caller keeps retrying instead of disconnecting.
 */
export function reissueFallbackMode(
  attempted: "watch" | "control",
): "watch" | null {
  return attempted === "control" ? "watch" : null;
}

/**
 * Whether reconnect attempt `attempt` (the 1-based count of
 * consecutive failures) escalates to a fresh session issued
 * through the host instead of remounting the frame with the
 * same session. Session tokens are short-lived: remounting a
 * stale session forever could never recover from an outage
 * that outlasts the token, so every MAX_RECONNECT_ATTEMPTS-th
 * failure escalates. Attempts otherwise keep retrying with
 * backoff — a drop never settles into a dead end while the
 * page stays open. Without a host there is nothing to
 * escalate to.
 */
export function reconnectAttemptReissues(
  attempt: number,
  hasHost: boolean,
): boolean {
  return hasHost && attempt > 0 && attempt % MAX_RECONNECT_ATTEMPTS === 0;
}

/**
 * Whether the detail page should be trying to hold a live
 * session right now (ADR-0042). The only settled no-live
 * states while the page is open are an explicit Disconnect
 * and a profile that is not running; every other absence of
 * a live session is a transient the page retries out of.
 */
export function shouldHoldLiveSession(input: {
  hasLiveSession: boolean;
  profileRunning: boolean;
  explicitDisconnect: boolean;
}): boolean {
  return (
    !input.hasLiveSession &&
    input.profileRunning &&
    !input.explicitDisconnect
  );
}

/**
 * The double-buffered mode switch (watch <-> control). A mode
 * switch used to tear the player down and rebuild the stream
 * behind the opaque connecting mask — the user watched the
 * reconnect instead of the desktop. Now the requested session
 * loads in a hidden frame underneath the live one and swaps in
 * only once it has painted real content; the live picture never
 * goes away. The decisions below are the whole state machine,
 * kept pure so the shell just executes them.
 *
 * The connect report alone does not end the wait: it fires
 * when the RFB handshake completes, and the first framebuffer
 * update lands seconds later on the small container (the
 * encoder producing its first full frame). Promoting on the
 * report showed the new frame's black canvas for exactly
 * those seconds (production-verified 2026-12-29, ADR-0050).
 * So a connected pending frame enters the content gate: the
 * shell samples its canvas until it demonstrably holds a
 * picture. The framed page is served from the console's own
 * origin in both editions, so the sample is readable; where
 * it ever is not, the verdict is "unavailable" and the gate
 * promotes on the connect report as before. A desktop that
 * is genuinely black must not strand the switch either, so
 * a blank verdict promotes once the cap has elapsed.
 */

/**
 * Identity of a session for swap purposes: mode + page URL.
 * The session token rides in the URL, so a re-issued session
 * is a different key even in the same mode.
 */
export function sessionSwapKey(session: RemoteSession): string {
  return `${session.mode}:${session.pageUrl}`;
}

/** The swap machine's view of the player: what is on screen,
 * and what (if anything) is loading underneath it. */
export interface SessionSwapState {
  liveKey: string;
  liveMode: "watch" | "control";
  pendingKey: string | null;
  pendingMode: "watch" | "control" | null;
  /** The pending frame's client has reported connected: its
   * stream is up and the content gate is armed — promotion
   * now waits for painted content, not for the report. */
  pendingConnected: boolean;
}

export type SessionRequestDecision = "ignore" | "buffer" | "replace-live";

/**
 * What to do when the host hands the player a session:
 * - already on screen, or already loading underneath: ignore
 *   (issuance echoes — the player's reconnect path and the
 *   host both deliver the same fresh session — must not
 *   double-load it);
 * - a different mode: buffer it underneath the live picture
 *   and swap when it connects;
 * - the same mode under a fresh token (a reconnect
 *   re-issuance): replace the live frame in place — its
 *   picture is already down, there is nothing to protect.
 */
export function sessionRequestDecision(
  state: SessionSwapState,
  next: RemoteSession,
): SessionRequestDecision {
  const key = sessionSwapKey(next);
  if (key === state.liveKey || key === state.pendingKey) return "ignore";
  return next.mode === state.liveMode ? "replace-live" : "buffer";
}

/** Buffer a session underneath the live frame, superseding
 * any pending session that never landed. */
export function withPendingSession(
  state: SessionSwapState,
  next: RemoteSession,
): SessionSwapState {
  return {
    ...state,
    pendingKey: sessionSwapKey(next),
    pendingMode: next.mode,
    pendingConnected: false,
  };
}

/** The pending frame's client reported connected: arm the
 * content gate. The frame stays underneath the live picture
 * until the gate promotes it. */
export function withPendingConnected(
  state: SessionSwapState,
): SessionSwapState {
  if (state.pendingKey === null || state.pendingConnected)
    return state;
  return { ...state, pendingConnected: true };
}

/** The pending session becomes the live one; nothing is
 * pending afterwards. A no-op without a pending session. */
export function promotePendingSession(
  state: SessionSwapState,
): SessionSwapState {
  if (state.pendingKey === null || state.pendingMode === null)
    return state;
  return {
    liveKey: state.pendingKey,
    liveMode: state.pendingMode,
    pendingKey: null,
    pendingMode: null,
    pendingConnected: false,
  };
}

/** Drop the pending session (it failed, timed out, or was
 * superseded by a direct live replacement). The live frame
 * is never touched. */
export function discardPendingSession(
  state: SessionSwapState,
): SessionSwapState {
  return {
    ...state,
    pendingKey: null,
    pendingMode: null,
    pendingConnected: false,
  };
}

export type FrameReportDecision =
  | "await-content"
  | "discard-pending"
  | "live"
  | "ignore";

/**
 * What a frame's connection report means for the swap:
 * - the pending frame connected: arm the content gate — the
 *   report means the handshake finished, not that a frame
 *   has been painted, so it never promotes by itself; a
 *   repeat report while the gate is armed changes nothing;
 * - the pending frame disconnected (its connect timeout is
 *   reported the same way): discard it — the live picture
 *   never flickered;
 * - the live frame: the ordinary stream lifecycle;
 * - any other key: a stale frame from a superseded session,
 *   already unloaded — ignore.
 */
export function frameReportDecision(
  state: SessionSwapState,
  key: string,
  status: PlayerStatus,
): FrameReportDecision {
  if (state.pendingKey !== null && key === state.pendingKey) {
    if (status === "connected")
      return state.pendingConnected ? "ignore" : "await-content";
    if (status === "disconnected") return "discard-pending";
    return "ignore";
  }
  if (key === state.liveKey) return "live";
  return "ignore";
}

/**
 * How long the content gate may hold a switch after the
 * pending frame connected. The observed first-frame latency
 * is two to five seconds; the cap sits past it so a warm
 * stream is never promoted early on the timer — and a
 * desktop that is genuinely black (a lock screen, a blank
 * wallpaper) still lands within a bounded wait instead of
 * stranding the switch on a sample that can never pass.
 */
export const CONTENT_GATE_CAP_MS = 8000;

/** Sampling period while the content gate is armed. */
export const CONTENT_GATE_POLL_MS = 200;

/**
 * Whether a downscaled RGBA sample of a frame's canvas
 * demonstrably holds a picture. Before its first frame the
 * client's canvas is one uniform dark surface (transparent
 * black until the display is built, the client's clear
 * color after); a real desktop is never that — it either
 * varies across the sample grid or has a brighter surface
 * somewhere. Uniform and dark is the only "no content"
 * verdict, so a dark but textured desktop (a terminal, a
 * dark IDE) still passes on variance alone.
 */
export function canvasSampleHasContent(
  rgba: ArrayLike<number>,
): boolean {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const luma =
      0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
    if (luma < min) min = luma;
    if (luma > max) max = luma;
  }
  if (max === -Infinity) return false;
  return max - min > 24 || max > 48;
}

/** What one sample of the pending frame's canvas found. */
export type FrameContentVerdict = "content" | "blank" | "unavailable";

/**
 * The content gate's ruling on one sample:
 * - content: promote — the pending frame holds a picture;
 * - unavailable: promote — the sample cannot run in this
 *   deployment (the framed page is not readable from the
 *   shell), so the gate must not strand the switch on a
 *   check it cannot perform; this degrades to the pre-gate
 *   behavior, promotion on the connect report;
 * - blank: wait, unless the cap has elapsed — then promote,
 *   because the picture may simply be a black desktop.
 */
export function contentGateDecision(input: {
  verdict: FrameContentVerdict;
  waitedMs: number;
}): "promote" | "wait" {
  if (input.verdict !== "blank") return "promote";
  return input.waitedMs >= CONTENT_GATE_CAP_MS ? "promote" : "wait";
}

/**
 * Delays (ms) before each successive post-promotion check of
 * the promoted frame's canvas (ADR-0052): the first check runs
 * 1.2 s after promotion, the second 3 s after the first. The
 * promotion refresh (ADR-0051) is requested at the busiest
 * moment of the switch — the initial frame's burst is still
 * draining through the client's queue — and its response can
 * lose rects the same way the first frame did. A refresh
 * requested into a drained queue repaints completely (that is
 * how toggling Scale healed the picture in production: its
 * resize flow re-requests a full frame after the burst). The
 * checks sit past the burst: the first catches a promotion
 * whose refresh response was lost, the second is the last
 * word before the shell leaves the stream alone.
 */
export const POST_PROMOTION_CHECK_DELAYS_MS: readonly number[] = [
  1200, 3000,
];

/**
 * The post-promotion check's ruling on one sample of the
 * promoted (now live) frame:
 * - content: done — the stream painted; no further checks.
 * - unavailable: done — the sample cannot run in this
 *   deployment, so the check must not fire refreshes blind;
 *   the promotion refresh already stands.
 * - blank: refresh — ask the client for another full frame,
 *   while checks remain; once the schedule is spent, done:
 *   the desktop may genuinely be black, and the stream's own
 *   updates own the picture from there.
 */
export function postPromotionRefreshDecision(input: {
  verdict: FrameContentVerdict;
  /** 0-based index of the check that produced this sample. */
  checkIndex: number;
}): "refresh" | "done" {
  if (input.verdict !== "blank") return "done";
  return input.checkIndex < POST_PROMOTION_CHECK_DELAYS_MS.length - 1
    ? "refresh"
    : "done";
}

/**
 * Whether the opaque connecting mask may cover the player.
 * The mask exists to hide the framed client's own connecting
 * screen before the first frame; it may show only when no
 * usable frame is on screen. While a mode switch is buffered,
 * the live frame keeps showing the desktop, so the mask stays
 * down whatever the pending frame is doing.
 */
export function connectingMaskVisible(input: {
  status: PlayerStatus;
  swapPending: boolean;
}): boolean {
  return input.status === "connecting" && !input.swapPending;
}

/** Whether the clear option is unlocked for this session. */
export function clearEntitled(session: RemoteSession): boolean {
  if (typeof session.clearQualityEntitled === "boolean") {
    return session.clearQualityEntitled;
  }
  return session.qualityTier !== "smooth";
}

/** Kasm resize setting per shell scale mode (stretch has no Kasm
 * equivalent; it maps to scale, the closest client behavior). */
export function kasmResizeMode(scale: PlayerScale): string {
  return scale === "original" ? "off" : "scale";
}

/**
 * Build the framed KasmVNC client URL for the shell: start from
 * the session's pageUrl (which already carries the path + token)
 * and set the client settings the shell owns. `show_control_bar`
 * is deliberately never set — the Kasm client hides its control
 * bar when the parameter is absent, so the shell is the only UI.
 * `show_dot` follows the session mode: a watch session receives a
 * fully transparent server cursor, so the client's dot-cursor
 * fallback is the only pointer the watcher sees; a control
 * session receives the real cursor and pins the fallback off.
 * `clipboard_up` / `clipboard_down` follow the session mode too:
 * with the control bar hidden the client defaults both clipboard
 * directions off, which silently drops the shell's Paste (the
 * client's `clipboardsnd` handler is gated on `clipboardUp`) and
 * its `clipboardrx` reports. Control sessions enable both; watch
 * sessions pin both off — no input goes up from a watcher, and
 * the shell discards `clipboardrx` outside control mode anyway.
 */
/**
 * Kasm client locale code for a console locale. The client's
 * dictionaries use underscores (zh_CN); the console uses BCP 47
 * (zh-CN). Other console locales are spelled the same in both.
 */
export function kasmLang(locale: string): string {
  return locale.replace("-", "_");
}

export function buildKasmEmbedUrl(
  session: RemoteSession,
  quality: PlayerQuality,
  scale: PlayerScale,
  locale?: string,
): string {
  const url = new URL(session.pageUrl, "http://veltab.invalid");
  const preset = QUALITY_PRESETS[quality];
  url.searchParams.set("autoconnect", "true");
  if (locale) {
    // The forked client honors ?lang= over the browser's language
    // list, so the player follows the console locale.
    url.searchParams.set("lang", kasmLang(locale));
  }
  url.searchParams.set("view_only", session.mode === "watch" ? "true" : "false");
  url.searchParams.set("show_dot", session.mode === "watch" ? "true" : "false");
  const clipboard = session.mode === "control" ? "true" : "false";
  url.searchParams.set("clipboard_up", clipboard);
  url.searchParams.set("clipboard_down", clipboard);
  url.searchParams.set("resize", kasmResizeMode(scale));
  url.searchParams.set("quality", String(preset.quality));
  url.searchParams.set(
    "dynamic_quality_min",
    String(preset.dynamicQualityMin),
  );
  url.searchParams.set(
    "dynamic_quality_max",
    String(preset.dynamicQualityMax),
  );
  url.searchParams.set("framerate", String(preset.frameRate));
  url.searchParams.set("compression", String(preset.compression));
  url.searchParams.set("video_quality", String(preset.videoQuality));
  url.searchParams.set("reconnect", "true");
  url.searchParams.set("reconnect_delay", "5000");
  url.searchParams.delete("show_control_bar");
  url.searchParams.delete("viewOnly");
  return url.pathname + url.search;
}

/**
 * postMessage payload for a direct paste: the client sets the
 * remote clipboard from the text and then injects the Ctrl+V
 * keystroke into the session, so the text lands in the focused
 * remote field in one step. The toolbar Paste button keeps
 * using "clipboardsnd" (transfer only, insertion left to the
 * user's own Ctrl+V) as the fallback for touch devices and
 * denied clipboard permissions.
 */
export function kasmClipboardPasteMessage(text: string): {
  action: string;
  value: string;
} {
  return { action: "clipboardpaste", value: text };
}

/**
 * Whether a keydown over the player is the shell's direct-paste
 * shortcut: Ctrl+V in control mode. Cmd+V is deliberately not
 * intercepted — the remote is a desktop browser driven with
 * Ctrl shortcuts, and a local Cmd+V keeps its local meaning.
 * Watch mode never intercepts: no input goes up from a watcher.
 */
export function isDirectPasteKey(input: {
  mode: "watch" | "control";
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
}): boolean {
  return (
    input.mode === "control" &&
    input.ctrlKey &&
    !input.metaKey &&
    (input.key === "v" || input.key === "V")
  );
}

/**
 * The message to post once the local clipboard read settles:
 * a non-empty string becomes a direct paste; an empty read or
 * a rejection (null) posts nothing, so the keystroke keeps the
 * meaning it would have had without the shell — a plain Ctrl+V
 * against the remote session's own clipboard.
 */
export function directPasteMessage(
  text: string | null,
): { action: string; value: string } | null {
  if (typeof text !== "string" || text.length === 0) return null;
  return kasmClipboardPasteMessage(text);
}

/**
 * The answer to the framed client's "clipboardreq": the
 * client intercepted a Ctrl+V inside the frame — where the
 * shell's keydown handler cannot see it — and is holding the
 * keystroke until the shell reports the local clipboard. The
 * answer always posts, even when there is nothing to paste:
 * the text when the read produced one, an empty string when
 * it produced nothing or was rejected (null). The client
 * treats an empty answer as "release the held keystroke as a
 * plain Ctrl+V against the remote clipboard", so not
 * answering would only stall the key for the client's full
 * wait window.
 */
export function clipboardRequestAnswer(
  text: string | null,
): { action: string; value: string } {
  return { action: "clipboardres", value: text ?? "" };
}

/**
 * postMessage payload asking the framed client for a full
 * framebuffer refresh. The client answers with its own
 * non-incremental framebuffer update request — the same one
 * it sends when its quality settings change — so the server
 * re-sends the whole frame and the client repaints it through
 * the normal path. The shell posts this to a pending frame at
 * promotion (ADR-0051): the client's painting is purely
 * update-driven, so without it a promoted stream whose first
 * frame never reached the canvas stays black on a static
 * remote screen, which sends no further updates.
 */
export function kasmRefreshMessage(): { action: string } {
  return { action: "refresh" };
}

/** postMessage payload switching quality on the live client. */
export function kasmQualityMessage(quality: PlayerQuality): {
  action: string;
  qualityLevel: number;
  frameRate: number;
} {
  const preset = QUALITY_PRESETS[quality];
  return {
    action: "setvideoquality",
    qualityLevel: preset.videoQuality,
    frameRate: preset.frameRate,
  };
}

/**
 * Who owns recovery while the live stream is down. The framed
 * Kasm client runs its own auto-reconnect first (the shell sets
 * reconnect=true in the embed URL); the shell's re-issue loop is
 * the backstop that takes over when the client's retries are
 * exhausted or the drop never entered them. The same union names
 * the recoveredBy field of the streamRecovered event.
 */
export type ReconnectOwner = "client" | "shell";

/**
 * What the shell may put over the picture while reconnecting.
 * While the client is inside its own reconnect attempts the
 * shell must not opaque-mask the player: a few seconds of
 * client recovery covered by the full "Reconnecting" mask
 * reads as a total failure. At most a small, non-covering hint
 * shows. The opaque mask is reserved for shell-owned recovery,
 * where the frame underneath is being remounted or re-issued
 * and there is no client picture left to protect.
 */
export function reconnectOverlayMode(input: {
  status: PlayerStatus;
  owner: ReconnectOwner;
}): "mask" | "hint" | "none" {
  if (input.status !== "reconnecting") return "none";
  return input.owner === "shell" ? "mask" : "hint";
}

/**
 * The framed client's own disconnect report (the
 * "stream_disconnect" message newer client builds send at the
 * moment an established stream drops): the WebSocket close
 * reason/code it captured, whether the close was clean, the
 * auto-reconnect attempt it scheduled, and whether it will
 * retry at all. Older client builds never send it — the shell
 * then runs the same episode bookkeeping from connection_state
 * transitions alone, with reason/code absent.
 */
export interface KasmDropReport {
  reason: string | null;
  code: number | null;
  clean: boolean;
  attempt: number | null;
  autoReconnect: boolean;
}

/** Parse a stream_disconnect message value; null when unusable. */
export function dropReportFromKasmMessage(
  value: unknown,
): KasmDropReport | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return {
    reason:
      typeof record["reason"] === "string" && record["reason"] !== ""
        ? record["reason"]
        : null,
    code:
      typeof record["code"] === "number" && Number.isFinite(record["code"])
        ? Math.floor(record["code"])
        : null,
    clean: record["clean"] === true,
    attempt:
      typeof record["attempt"] === "number" &&
      Number.isFinite(record["attempt"]) &&
      record["attempt"] >= 0
        ? Math.floor(record["attempt"])
        : null,
    autoReconnect: record["autoReconnect"] === true,
  };
}

/**
 * The streamDisconnect operation-stream event for one drop
 * episode. Recorded when the episode opens; a drop is a
 * failure in the stream, so the status is "error". Fields the
 * client did not provide stay absent — never invented.
 */
export function streamDisconnectEvent(input: {
  drop: KasmDropReport | null;
  secondsConnected: number | null;
  /** Effective client attempt (the report's, or the path's floor). */
  attempt: number;
  /** Whether the client's own auto-reconnect is working the drop. */
  autoReconnect: boolean;
}): StreamEventInput {
  const detail: Record<string, unknown> = {
    attempt: Math.max(0, Math.floor(input.attempt)),
    autoReconnect: input.autoReconnect,
  };
  if (input.drop) {
    if (input.drop.reason !== null) detail["reason"] = input.drop.reason;
    if (input.drop.code !== null) detail["code"] = input.drop.code;
    detail["clean"] = input.drop.clean;
  }
  if (input.secondsConnected !== null) {
    detail["secondsConnected"] = Math.max(
      0,
      Math.round(input.secondsConnected),
    );
  }
  return { kind: "streamDisconnect", status: "error", detail };
}

/**
 * The streamRecovered event closing one episode: which side
 * recovered the stream, how long it was down, and how many
 * attempts each side spent on it.
 */
export function streamRecoveredEvent(input: {
  recoveredBy: ReconnectOwner;
  downSeconds: number;
  clientAttempt: number | null;
  shellAttempts: number;
}): StreamEventInput {
  const detail: Record<string, unknown> = {
    recoveredBy: input.recoveredBy,
    downSeconds: Math.max(0, Math.round(input.downSeconds)),
    shellAttempts: Math.max(0, Math.floor(input.shellAttempts)),
  };
  if (input.clientAttempt !== null) {
    detail["clientAttempt"] = Math.max(
      0,
      Math.floor(input.clientAttempt),
    );
  }
  return { kind: "streamRecovered", status: "ok", detail };
}

/** Map a Kasm client connection_state value to a shell status. */
export function statusFromKasmState(
  value: unknown,
): PlayerStatus | null {
  switch (value) {
    case "connecting":
    case "init":
      return "connecting";
    case "connected":
      return "connected";
    case "reconnecting":
      // The client's own auto-reconnect (the shell sets
      // reconnect=true): without this mapping the shell kept
      // showing "Connected" while the framed client sat in its
      // reconnect loop — the top bar must tell the same truth
      // as the player.
      return "reconnecting";
    case "disconnecting":
    case "disconnected":
      return "disconnected";
    default:
      return null;
  }
}
