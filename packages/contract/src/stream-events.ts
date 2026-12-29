/**
 * Client-reported stream events: the console's embedded player
 * reports watch-stream disconnect episodes to the profile's
 * operation stream (POST /v1/profiles/{id}/stream-events), so a
 * dropped stream leaves a server-side trace the transport
 * decision can be made from. The wire shape is deliberately
 * tiny and closed: two kinds, two statuses, and an allowlisted
 * detail object — servers sanitize with parseStreamEventBody
 * and store only what it returns, so a client can never write
 * arbitrary keys into the operation stream.
 *
 * One episode produces two entries: streamDisconnect when an
 * established stream drops (status "error": a drop is a
 * failure in the stream) and streamRecovered when the picture
 * is back (status "ok"), naming which side recovered it — the
 * framed client's own auto-reconnect ("client") or the player
 * shell's re-issue loop ("shell"). An episode that never
 * recovers leaves the disconnect entry standing alone, which
 * is itself the signal.
 */

export const STREAM_EVENT_KINDS = ["streamDisconnect", "streamRecovered"] as const;
export type StreamEventKind = (typeof STREAM_EVENT_KINDS)[number];

export type StreamEventStatus = "ok" | "error";

export interface StreamEventInput {
  kind: StreamEventKind;
  status: StreamEventStatus;
  detail: Record<string, unknown>;
}

/** Upper bounds for numeric detail fields (seconds / counts). */
const MAX_SECONDS = 7 * 24 * 3600;
const MAX_ATTEMPTS = 1000;
const MAX_REASON_LENGTH = 200;

function boundedSeconds(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.min(Math.round(value), MAX_SECONDS);
}

function boundedAttempts(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.min(Math.floor(value), MAX_ATTEMPTS);
}

/**
 * Sanitize one event's detail against the allowlist for its
 * kind. Unknown keys and wrong-typed values are dropped, never
 * rejected: the entry still records the episode, just without
 * the fields the client got wrong.
 */
export function sanitizeStreamEventDetail(
  kind: StreamEventKind,
  detail: unknown,
): Record<string, unknown> {
  const source =
    detail !== null && typeof detail === "object" && !Array.isArray(detail)
      ? (detail as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {};
  if (kind === "streamDisconnect") {
    // The framed client's disconnect report: WebSocket close
    // reason/code when it provides them (older client builds
    // report neither — both stay absent, never invented).
    if (typeof source["reason"] === "string" && source["reason"] !== "") {
      out["reason"] = source["reason"].slice(0, MAX_REASON_LENGTH);
    }
    if (
      typeof source["code"] === "number" &&
      Number.isFinite(source["code"])
    ) {
      out["code"] = Math.floor(source["code"]);
    }
    if (typeof source["clean"] === "boolean") out["clean"] = source["clean"];
    if (typeof source["autoReconnect"] === "boolean") {
      out["autoReconnect"] = source["autoReconnect"];
    }
    const secondsConnected = boundedSeconds(source["secondsConnected"]);
    if (secondsConnected !== null) out["secondsConnected"] = secondsConnected;
    const attempt = boundedAttempts(source["attempt"]);
    if (attempt !== null) out["attempt"] = attempt;
    return out;
  }
  // streamRecovered
  if (source["recoveredBy"] === "client" || source["recoveredBy"] === "shell") {
    out["recoveredBy"] = source["recoveredBy"];
  }
  const downSeconds = boundedSeconds(source["downSeconds"]);
  if (downSeconds !== null) out["downSeconds"] = downSeconds;
  const clientAttempt = boundedAttempts(source["clientAttempt"]);
  if (clientAttempt !== null) out["clientAttempt"] = clientAttempt;
  const shellAttempts = boundedAttempts(source["shellAttempts"]);
  if (shellAttempts !== null) out["shellAttempts"] = shellAttempts;
  return out;
}

/**
 * Validate a stream-events request body. Returns the sanitized
 * event, or null when the envelope itself is unusable (unknown
 * kind/status, detail not an object) — servers answer 400.
 */
export function parseStreamEventBody(body: unknown): StreamEventInput | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const record = body as Record<string, unknown>;
  const kind = record["kind"];
  if (
    typeof kind !== "string" ||
    !(STREAM_EVENT_KINDS as readonly string[]).includes(kind)
  ) {
    return null;
  }
  const status = record["status"];
  if (status !== "ok" && status !== "error") return null;
  const detail = record["detail"];
  if (detail !== undefined && (detail === null || typeof detail !== "object" || Array.isArray(detail))) {
    return null;
  }
  const eventKind = kind as StreamEventKind;
  return {
    kind: eventKind,
    status,
    detail: sanitizeStreamEventDetail(eventKind, detail ?? {}),
  };
}
