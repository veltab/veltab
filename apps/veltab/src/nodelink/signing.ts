/**
 * NodeLink frame signing, verification, nonce replay protection,
 * and the AIP-193 error mapping. All protocol constants and signing
 * inputs come from @veltab/contract.
 */

import {
  createPublicKey,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import {
  isNodeLinkCommandType,
  isNodeLinkEventType,
  isNodeLinkStreamType,
  NODELINK_LIMITS,
  nodeLinkSigningInput,
  type NodeLinkErrorReason,
  type NodeLinkFrame,
  type NodeLinkFrameError,
} from "@veltab/contract";

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const SESSION_FRAME_TYPES = new Set(["hello", "heartbeat", "events.ack"]);

const ERROR_TABLE: Record<NodeLinkErrorReason, { code: number; status: string }> = {
  NODELINK_SIGNATURE_INVALID: { code: 401, status: "UNAUTHENTICATED" },
  NODELINK_TIMESTAMP_SKEW: { code: 401, status: "UNAUTHENTICATED" },
  NODELINK_NONCE_REPLAY: { code: 401, status: "UNAUTHENTICATED" },
  NODELINK_PROTOCOL_VERSION_UNSUPPORTED: { code: 412, status: "FAILED_PRECONDITION" },
  NODELINK_NOT_RECONCILED: { code: 412, status: "FAILED_PRECONDITION" },
  NODELINK_STALE_EPOCH: { code: 412, status: "FAILED_PRECONDITION" },
  NODELINK_FRAME_TOO_LARGE: { code: 400, status: "INVALID_ARGUMENT" },
  NODELINK_UNKNOWN_TYPE: { code: 400, status: "INVALID_ARGUMENT" },
  NODELINK_INVALID_PAYLOAD: { code: 400, status: "INVALID_ARGUMENT" },
  NODELINK_PROFILE_NOT_FOUND: { code: 404, status: "NOT_FOUND" },
  NODELINK_INSTANCE_NOT_FOUND: { code: 404, status: "NOT_FOUND" },
  NODELINK_SNAPSHOT_NOT_FOUND: { code: 404, status: "NOT_FOUND" },
  NODELINK_CAPACITY_EXCEEDED: { code: 429, status: "RESOURCE_EXHAUSTED" },
  NODELINK_RATE_LIMITED: { code: 429, status: "RESOURCE_EXHAUSTED" },
  NODELINK_DRAINING: { code: 503, status: "UNAVAILABLE" },
  NODELINK_INTERNAL: { code: 500, status: "INTERNAL" },
};

export class NodeLinkError extends Error {
  readonly reason: NodeLinkErrorReason;

  constructor(reason: NodeLinkErrorReason, message?: string) {
    super(message ?? reason);
    this.name = "NodeLinkError";
    this.reason = reason;
  }
}

/** Build the AIP-193 frame error for a reason. */
export function frameError(
  reason: NodeLinkErrorReason,
  message: string,
): NodeLinkFrameError {
  const mapped = ERROR_TABLE[reason];
  return {
    code: mapped.code,
    status: mapped.status,
    reason,
    message,
  };
}

/** Sign a NodeLink frame's canonical signing input with Ed25519. */
export function signPayload(
  privateKey: KeyObject,
  type: string,
  ts: number,
  nonce: string,
  payload: unknown,
): string {
  const input = nodeLinkSigningInput({ type, ts, nonce, payload });
  return sign(null, Buffer.from(input, "utf8"), privateKey).toString("base64url");
}

/** 16 random bytes as base64url without padding. */
export function makeNonce(): string {
  return randomBytes(16).toString("base64url");
}

/** Build and sign one complete frame. */
export function buildFrame(
  privateKey: KeyObject,
  type: string,
  payload: unknown,
  id?: string,
): NodeLinkFrame {
  const ts = Date.now();
  const nonce = makeNonce();
  const frame: NodeLinkFrame = {
    type,
    ts,
    nonce,
    payload,
    sig: signPayload(privateKey, type, ts, nonce, payload),
  };
  if (id !== undefined) frame.id = id;
  return frame;
}

/** Seen-nonce cache bounded by 2 x clockSkewMs. */
export class NonceCache {
  private readonly seen = new Map<string, number>();

  private prune(now: number): void {
    for (const [nonce, expiresAt] of this.seen) {
      if (expiresAt <= now) this.seen.delete(nonce);
    }
  }

  has(nonce: string, now: number = Date.now()): boolean {
    this.prune(now);
    return this.seen.has(nonce);
  }

  record(nonce: string, now: number = Date.now()): void {
    this.prune(now);
    this.seen.set(nonce, now + 2 * NODELINK_LIMITS.clockSkewMs);
  }

  /** Record a nonce unless it was already seen; false on replay. */
  checkAndRecord(nonce: string, _ts: number, now: number = Date.now()): boolean {
    if (this.has(nonce, now)) return false;
    this.record(nonce, now);
    return true;
  }
}

function isKnownFrameType(type: string): boolean {
  // Stream frame types are also event types (node→cloud), but list them
  // explicitly so cloud→node stream frames stay covered if the sets diverge.
  return (
    SESSION_FRAME_TYPES.has(type) ||
    isNodeLinkCommandType(type) ||
    isNodeLinkEventType(type) ||
    isNodeLinkStreamType(type)
  );
}

/**
 * Verify an inbound frame per spec §3 steps 2–5 (size is checked by
 * the transport before parsing). Returns the error reason or null.
 * The nonce is recorded only after every check passes.
 */
export function verifyInbound(
  frame: NodeLinkFrame,
  publicKeyRaw: Buffer,
  nonceCache: NonceCache,
  now: number,
): NodeLinkErrorReason | null {
  if (!isKnownFrameType(frame.type)) return "NODELINK_UNKNOWN_TYPE";
  if (!Number.isSafeInteger(frame.ts)) return "NODELINK_TIMESTAMP_SKEW";
  if (Math.abs(now - frame.ts) > NODELINK_LIMITS.clockSkewMs) {
    return "NODELINK_TIMESTAMP_SKEW";
  }
  if (nonceCache.has(frame.nonce, now)) return "NODELINK_NONCE_REPLAY";

  let valid = false;
  try {
    const spkiDer = Buffer.concat([SPKI_ED25519_PREFIX, publicKeyRaw]);
    const publicKey = createPublicKey({
      key: spkiDer,
      format: "der",
      type: "spki",
    });
    const input = nodeLinkSigningInput({
      type: frame.type,
      ts: frame.ts,
      nonce: frame.nonce,
      payload: frame.payload,
    });
    valid = verify(
      null,
      Buffer.from(input, "utf8"),
      publicKey,
      Buffer.from(frame.sig, "base64url"),
    );
  } catch {
    valid = false;
  }
  if (!valid) return "NODELINK_SIGNATURE_INVALID";

  nonceCache.record(frame.nonce, now);
  return null;
}
