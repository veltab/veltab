/**
 * NodeLink v1: the signed frame protocol between the cloud and a
 * remote BrowserHost node. This module is the wire
 * contract for it: frame envelope, command/event payloads,
 * registration shapes, and the pure canonical-serialization and
 * signing-input functions both sides use to build byte-identical
 * signing inputs.
 */

import type { EngineId } from "./engines";
import type { GuestSpec } from "./guest";

export const NODELINK_PROTOCOL_VERSION = 1;
export const NODELINK_MIN_PROTOCOL_VERSION = 1;
export const NODELINK_SIGNING_DOMAIN = "veltab-nodelink-v1";
export const NODELINK_LIMITS = {
  maxFrameBytes: 1_048_576, // 1 MiB serialized frame cap
  maxDataPayloadBytes: 262_144, // 256 KiB cap for data.* base64 fallback payloads
  heartbeatIntervalSeconds: 30,
  clockSkewMs: 300_000, // ±5 min signature timestamp window
  requestTimeoutMs: 30_000,
  snapshotRequestTimeoutMs: 120_000,
  maxEventResendBuffer: 1_000, // unacked events kept for resend
  maxFramesPerMinute: 600, // per node, either direction, excl. heartbeat
  dataChunkBase64Chars: 393_216, // chunk size for data.fetch bodies (base64 chars)
} as const;

/** Node CPU architecture. */
export type NodeLinkArch = "amd64" | "arm64";

/** One engine as the node reports it. */
export interface NodeLinkEngineInfo {
  id: EngineId;
  version: string;
  available: boolean;
}

/** Node capacity snapshot. */
export interface NodeLinkCapacity {
  maxProfiles: number;
  running: number;
  freeSlots: number;
}

/** Node runtime capability facts (mirrors @veltab/host RuntimeCapabilities). */
export interface NodeLinkCaps {
  dataPersistsWhenStopped: boolean;
  rawTcp: boolean;
}

/** Live lifecycle state of a profile on the node. */
export type NodeLinkProfileState = "stopped" | "starting" | "running" | "stopping" | "failed";

/** One managed browser instance (mirrors @veltab/host Instance). */
export interface NodeLinkInstance {
  ref: string;
  image: string;
  running: boolean;
  startedAt?: string | null;
  labels: Record<string, string>;
}

/** Creation input for one instance (mirrors @veltab/host InstanceSpec). */
export interface NodeLinkInstanceSpec {
  ref: string;
  image: string;
  platform?: string;
  env: Record<string, string>;
  labels: Record<string, string>;
  resources?: NodeLinkResources | null;
  placement?: string | null;
}

/**
 * Wire-safe instance resources for NodeLink frames. The frame
 * signature canonical form (canonicalJson) only supports safe
 * integers, so vCPU travels as milli-units (1000 = 1 vCPU); the
 * node converts back to a fractional vCPU for its runtime. Sending
 * a fractional vcpu here makes the frame unsignable and the
 * command undeliverable.
 */
export interface NodeLinkResources {
  vcpuMilli: number;
  memoryMib: number;
  diskMb: number;
}

/**
 * The full server-side profile record the cloud sends the node
 * (mirrors @veltab/browser ProfileRecord). This channel is node-only,
 * so it carries secrets the public wire resource never does.
 */
export interface NodeLinkProfileRecord {
  id: string;
  displayName: string;
  seed: number;
  timezone: string;
  language: string;
  proxyUri: string | null;
  engine: EngineId;
  platform: string;
  screenOverride: string | null;
  extensions: string[];
  kasmPassword: string;
  tags: string[];
  startUrl: string | null;
  cameraPassthrough: boolean;
  idleStopMinutes: number | null;
  autoSnapshotHours?: number | null;
  pinned?: boolean;
  resident?: boolean;
  createdAt: string;
}

/** All-optional profile update sent over the control channel. */
export interface NodeLinkProfilePatch {
  displayName?: string;
  timezone?: string;
  language?: string;
  proxyUri?: string | null;
  tags?: string[];
  startUrl?: string | null;
  platform?: string;
  screenOverride?: string | null;
  cameraPassthrough?: boolean;
  idleStopMinutes?: number | null;
  autoSnapshotHours?: number | null;
  resident?: boolean;
  pinned?: boolean;
}

/** Generic acknowledgement result. */
export interface NodeLinkAckResult {
  ok: true;
}

/** Every frame on the wire is one JSON object. */
export interface NodeLinkFrame {
  type: string;
  /** Request/response pairing id; present on requests and responses, absent on events. */
  id?: string;
  /** Unix epoch milliseconds when the frame was signed (integer). */
  ts: number;
  /** base64url (no padding) 16 random bytes; unique inside the timestamp window. */
  nonce: string;
  payload: unknown;
  /** base64url (no padding) Ed25519 signature, 64 bytes. */
  sig: string;
}
export interface NodeLinkRequestFrame<P = unknown> extends Omit<NodeLinkFrame, "payload"> {
  id: string;
  payload: P;
}
export interface NodeLinkResponseFrame<P = unknown> extends Omit<NodeLinkFrame, "payload"> {
  id: string;
  payload: NodeLinkResult<P>;
}
export type NodeLinkResult<P> = { ok: true; result: P } | { ok: false; error: NodeLinkFrameError };
export interface NodeLinkEventFrame<P = unknown> extends Omit<NodeLinkFrame, "id" | "payload"> {
  payload: P;
}
export interface NodeLinkFrameError {
  /** HTTP-style status code from the AIP-193 table. */
  code: number;
  /** google.rpc canonical name, e.g. "FAILED_PRECONDITION". */
  status: string;
  reason: NodeLinkErrorReason;
  message: string;
}

/** Machine-readable frame error reasons (AIP-193 style). */
export const NODELINK_ERROR_REASONS = [
  "NODELINK_SIGNATURE_INVALID", // 401 UNAUTHENTICATED
  "NODELINK_TIMESTAMP_SKEW", // 401 UNAUTHENTICATED
  "NODELINK_NONCE_REPLAY", // 401 UNAUTHENTICATED
  "NODELINK_PROTOCOL_VERSION_UNSUPPORTED", // 412 FAILED_PRECONDITION
  "NODELINK_NOT_RECONCILED", // 412 FAILED_PRECONDITION
  "NODELINK_STALE_EPOCH", // 412 FAILED_PRECONDITION
  "NODELINK_FRAME_TOO_LARGE", // 400 INVALID_ARGUMENT
  "NODELINK_UNKNOWN_TYPE", // 400 INVALID_ARGUMENT
  "NODELINK_INVALID_PAYLOAD", // 400 INVALID_ARGUMENT
  "NODELINK_PROFILE_NOT_FOUND", // 404 NOT_FOUND
  "NODELINK_INSTANCE_NOT_FOUND", // 404 NOT_FOUND
  "NODELINK_SNAPSHOT_NOT_FOUND", // 404 NOT_FOUND
  "NODELINK_CAPACITY_EXCEEDED", // 429 RESOURCE_EXHAUSTED
  "NODELINK_RATE_LIMITED", // 429 RESOURCE_EXHAUSTED
  "NODELINK_DRAINING", // 503 UNAVAILABLE
  "NODELINK_INTERNAL", // 500 INTERNAL
] as const;
export type NodeLinkErrorReason = (typeof NODELINK_ERROR_REASONS)[number];

/** First frame after connect: node identity, capabilities, and capacity. */
export interface NodeLinkHelloPayload {
  agentVersion: string;
  protocolVersion: number;
  engines: NodeLinkEngineInfo[];
  arch: NodeLinkArch;
  os: string;
  capacity: NodeLinkCapacity;
  caps: NodeLinkCaps;
  imagesPresent: string[];
}

/** One profile the cloud assigns to this node at hello. */
export interface NodeLinkOwnershipAssignment {
  profileId: string;
  ownershipEpoch: number;
  state: NodeLinkProfileState;
}

/** Hello result: protocol facts plus the ownership table. */
export interface NodeLinkHelloResult {
  accepted: true;
  protocolVersion: number;
  minProtocolVersion: number;
  platformKeyId: string;
  serverTime: string;
  assignments: NodeLinkOwnershipAssignment[];
}

/** Periodic node liveness frame (session frame, no id). */
export interface NodeLinkHeartbeatPayload {
  running: { profileId: string; since: string }[];
  runningCount: number;
  freeSlots: number;
  loadHint?: { memoryFreeMb?: number };
}

/** Capability change facts (event payload without seq). */
export interface NodeLinkCapabilitiesPayload {
  engines: NodeLinkEngineInfo[];
  capacity: NodeLinkCapacity;
  caps: NodeLinkCaps;
  imagesPresent: string[];
}

/** Cloud→node event acknowledgement watermark (session frame, no id). */
export interface NodeLinkEventsAckPayload {
  ackedSeq: number;
}

/** Cloud→node commands, request/response. */
export const NODELINK_COMMAND_TYPES = [
  "instance.start",
  "instance.stop",
  "instance.inspect",
  "instance.remove",
  "instance.list",
  "profile.create",
  "profile.update",
  "profile.remove",
  "profile.start",
  "profile.stop",
  "profile.clone",
  "snapshot.create",
  "snapshot.restore",
  "snapshot.list",
  "snapshot.delete",
  "data.listExtensions",
  "data.installExtension",
  "data.removeExtension",
  "data.listDownloads",
  "data.download",
  "data.upload",
  "data.diskUsage",
  "data.cleanCache",
  "data.logs",
  "data.fetch",
  "data.wsOpen",
  "session.tick",
  "node.drain",
  "node.update",
] as const;
export type NodeLinkCommandType = (typeof NODELINK_COMMAND_TYPES)[number];

/** One cloud-computed session decision. */
export interface NodeLinkTickDecision {
  profileId: string;
  action: "stop" | "restart" | "snapshot";
  reason: string;
}

/**
 * Single-use R2 presigned URL (PUT for upload, GET for download),
 * lifetime ≤ 15 min.
 */
export interface NodeLinkPresignedTransfer {
  url: string;
  expiresAt: string;
}

export interface NodeLinkCommandPayloads {
  "instance.start": {
    spec: NodeLinkInstanceSpec;
    guest: GuestSpec;
    ownershipEpoch: number;
  };
  "instance.stop": { ref: string };
  "instance.inspect": { ref: string };
  "instance.remove": { ref: string };
  "instance.list": { labels?: Record<string, string> };
  "profile.create": { profile: NodeLinkProfileRecord };
  "profile.update": { profileId: string; patch: NodeLinkProfilePatch };
  "profile.remove": { profileId: string; deleteData: boolean };
  "profile.start": {
    profileId: string;
    ownershipEpoch: number;
    startUrl?: string | null;
  };
  "profile.stop": { profileId: string };
  "profile.clone": {
    profileId: string;
    newProfileId: string;
    displayName: string;
  };
  "snapshot.create": {
    profileId: string;
    label: string;
    ownershipEpoch: number;
    upload: NodeLinkPresignedTransfer;
  };
  "snapshot.restore": {
    profileId: string;
    name: string;
    ownershipEpoch: number;
    download: NodeLinkPresignedTransfer;
    sizeBytes: number;
    sha256: string;
  };
  "snapshot.list": { profileId: string };
  "snapshot.delete": { profileId: string; name: string };
  "data.listExtensions": { profileId: string };
  "data.installExtension": {
    profileId: string;
    name: string;
    contentBase64: string;
  };
  "data.removeExtension": { profileId: string; name: string };
  "data.listDownloads": { profileId: string };
  "data.download": { profileId: string; filename: string };
  "data.upload": {
    profileId: string;
    name: string;
    contentBase64: string;
  };
  "data.diskUsage": { profileId: string };
  "data.cleanCache": { profileId: string };
  "data.logs": { profileId: string };
  "data.fetch": {
    profileId: string;
    port: number;
    method: string;
    /** Path plus query string; always starts with `/`. */
    path: string;
    /** Ordered header pairs, forwarded verbatim to the loopback data plane. */
    headers: [string, string][];
    /** First (or only) request body chunk, base64 encoded. */
    bodyBase64?: string;
    /** Total body chunks including the first; absent means 1. */
    bodyChunks?: number;
  };
  "data.wsOpen": {
    streamId: string;
    profileId: string;
    port: number;
    /** Path plus query string; always starts with `/`. */
    path: string;
    /** Ordered header pairs, forwarded verbatim to the loopback data plane. */
    headers: [string, string][];
  };
  "session.tick": { decisions: NodeLinkTickDecision[] };
  "node.drain": { reason?: string };
  "node.update": {
    latestAgentVersion: string;
    platformPublicKey?: string;
    platformKeyId?: string;
    /**
     * Retire a previously rotated-out platform key: the node drops
     * the named key from its trusted set. Sent only after every node
     * has adopted the successor key, so in-flight material signed
     * with the retiring key has drained.
     */
    platformRetireKeyId?: string;
  };
}

export interface NodeLinkCommandResults {
  "instance.start": NodeLinkInstance;
  "instance.stop": NodeLinkAckResult;
  "instance.inspect": NodeLinkInstance | null;
  "instance.remove": NodeLinkAckResult;
  "instance.list": { instances: NodeLinkInstance[] };
  "profile.create": { profile: NodeLinkProfileRecord };
  "profile.update": { profile: NodeLinkProfileRecord };
  "profile.remove": NodeLinkAckResult;
  "profile.start": {
    profileId: string;
    state: NodeLinkProfileState;
  };
  "profile.stop": {
    profileId: string;
    state: NodeLinkProfileState;
  };
  "profile.clone": { profile: NodeLinkProfileRecord };
  "snapshot.create": {
    name: string;
    sizeBytes: number;
    sha256: string;
    createdAt: string;
  };
  "snapshot.restore": NodeLinkAckResult;
  "snapshot.list": {
    snapshots: { name: string; sizeBytes: number; createdAt: string }[];
  };
  "snapshot.delete": NodeLinkAckResult;
  "data.listExtensions": {
    extensions: { name: string; enabled?: boolean }[];
  };
  "data.installExtension": { name: string };
  "data.removeExtension": NodeLinkAckResult;
  "data.listDownloads": {
    downloads: { filename: string; sizeBytes: number }[];
  };
  "data.download": { filename: string; contentBase64: string };
  "data.upload": NodeLinkAckResult;
  "data.diskUsage": { totalMb: number; cacheMb: number };
  "data.cleanCache": { ok: boolean; freedBytes?: number };
  "data.logs": { logs: string };
  "data.fetch": {
    status: number;
    headers: [string, string][];
    /** First (or only) response body chunk, base64 encoded. */
    bodyBase64?: string;
    /** Total response chunks including the first; absent means 1. */
    bodyChunks?: number;
  };
  "data.wsOpen": NodeLinkAckResult;
  "session.tick": { applied: string[] };
  "node.drain": { draining: true; runningCount: number };
  "node.update": { agentVersion: string; updateAvailable: boolean };
}

/** Node→cloud events, no id; every event payload carries `seq`. */
export const NODELINK_EVENT_TYPES = [
  "capabilities",
  "node.reconciled",
  "profile.stateChanged",
  "profile.calibrated",
  "instance.crashed",
  "snapshot.done",
  "metering.edge",
  "audit",
  "data.wsData",
  "data.wsClose",
  "data.fetchChunk",
] as const;
export type NodeLinkEventType = (typeof NODELINK_EVENT_TYPES)[number];

/**
 * Cloud→node stream frames: no result response and no id. The
 * payload shapes equal the same-named event payloads minus `seq`.
 */
export const NODELINK_STREAM_TYPES = [
  "data.wsData",
  "data.wsClose",
  "data.fetchChunk",
] as const;
export type NodeLinkStreamType = (typeof NODELINK_STREAM_TYPES)[number];

/** One audit entry emitted by the node. */
export interface NodeLinkAuditEntry {
  at: string;
  commandType: string;
  commandId: string;
  result: "ok" | "error";
  reason?: string;
}

export interface NodeLinkEventPayloads {
  capabilities: NodeLinkCapabilitiesPayload & { seq: number };
  "node.reconciled": {
    seq: number;
    kept: string[];
    destroyed: string[];
    orphansDestroyed: string[];
  };
  "profile.stateChanged": {
    seq: number;
    profileId: string;
    state: NodeLinkProfileState;
    reason?: string;
    at: string;
  };
  "profile.calibrated": {
    seq: number;
    profileId: string;
    exitIp?: string | null;
    timezone: string;
    language: string;
    region?: string | null;
    chromeVersion?: string | null;
    at: string;
  };
  "instance.crashed": {
    seq: number;
    profileId: string;
    ref: string;
    exitCode?: number | null;
    reason?: string;
    at: string;
  };
  "snapshot.done": {
    seq: number;
    profileId: string;
    name: string;
    sizeBytes: number;
    sha256: string;
    ownershipEpoch: number;
    at: string;
  };
  "metering.edge": {
    seq: number;
    profileId: string;
    edge: "started" | "stopped";
    at: string;
    ownershipEpoch: number;
    egressBytesTotal?: number;
  };
  audit: { seq: number; entries: NodeLinkAuditEntry[] };
  "data.wsData": {
    seq: number;
    streamId: string;
    /** Exactly one of dataBase64 or dataText is set. */
    dataBase64?: string;
    dataText?: string;
  };
  "data.wsClose": {
    seq: number;
    streamId: string;
    code?: number;
    reason?: string;
  };
  "data.fetchChunk": {
    seq: number;
    /** The data.fetch frame id this chunk belongs to. */
    refId: string;
    index: number;
    dataBase64: string;
  };
}

/** Payload shapes for cloud→node stream frames (event payloads minus `seq`). */
export type NodeLinkStreamPayloads = {
  [T in NodeLinkStreamType]: Omit<NodeLinkEventPayloads[T], "seq">;
};

/** Registration request (HTTP, not a frame). */
export interface RegisterNodeRequest {
  /** One-shot vtr_… token; cloud stores only its SHA-256 hash. */
  registrationToken: string;
  /** base64url Ed25519 public key, 32 bytes. */
  publicKey: string;
  /** Defaults to the node hostname cloud-side. */
  name?: string;
  agentVersion: string;
  protocolVersion: number;
  arch: NodeLinkArch;
  os: string;
  engines: NodeLinkEngineInfo[];
}

/** Registration response (HTTP, not a frame). */
export interface RegisterNodeResponse {
  nodeId: string;
  /**
   * Display identifier derived from the node id
   * (n-<node-id>.veltab.app). Display only: it is not registered
   * in DNS and no tunnel is provisioned for it.
   */
  hostname: string;
  /** base64url Ed25519 platform signing public key. */
  platformPublicKey: string;
  platformKeyId: string;
  /** Current cloud protocol version. */
  protocolVersion: number;
  /** Oldest node protocol the cloud still serves. */
  minProtocolVersion: number;
  heartbeatIntervalSeconds: number;
}

/**
 * Deterministic JSON for signing: object keys sorted ascending by
 * UTF-16 code-unit order, arrays keep order, undefined object
 * properties omitted, undefined array items and top-level undefined
 * serialize as null, numbers must be safe integers.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value) as string;
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw new TypeError(`canonicalJson: unsupported number ${value}`);
      }
      return String(value);
    case "object": {
      if (Array.isArray(value)) {
        const items = Array.from(value, (item) => canonicalJson(item));
        return `[${items.join(",")}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort();
      const parts = keys.map(
        (key) => `${JSON.stringify(key) as string}:${canonicalJson(record[key])}`,
      );
      return `{${parts.join(",")}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported value type ${typeof value}`);
  }
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

function rotr(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

function utf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** SHA-256 of the UTF-8 encoding of `text`, lowercase hex. */
export function sha256Hex(text: string): string {
  const input = utf8Bytes(text);
  const bitLength = input.length * 8;
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength);
  data.set(input);
  data[input.length] = 0x80;
  const view = new DataView(data.buffer);
  const highBits = Math.floor(bitLength / 0x100000000);
  const lowBits = bitLength >>> 0;
  view.setUint32(paddedLength - 8, highBits, false);
  view.setUint32(paddedLength - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((value) => value.toString(16).padStart(8, "0"))
    .join("");
}

/** SHA-256 hex of the canonical payload (undefined/null hash as "null"). */
export function nodeLinkPayloadHash(payload: unknown): string {
  return sha256Hex(canonicalJson(payload ?? null));
}

/**
 * The exact five-line UTF-8 string both sides sign: domain, type,
 * decimal ts, nonce, payload SHA-256 hex (no trailing newline).
 */
export function nodeLinkSigningInput(frame: {
  type: string;
  ts: number;
  nonce: string;
  payload?: unknown;
}): string {
  if (!Number.isSafeInteger(frame.ts)) {
    throw new TypeError(`nodeLinkSigningInput: ts must be a safe integer, got ${frame.ts}`);
  }
  return [
    NODELINK_SIGNING_DOMAIN,
    frame.type,
    String(frame.ts),
    frame.nonce,
    nodeLinkPayloadHash(frame.payload),
  ].join("\n");
}

/** True when `value` is a known NodeLink command type. */
export function isNodeLinkCommandType(value: string): value is NodeLinkCommandType {
  return (NODELINK_COMMAND_TYPES as readonly string[]).includes(value);
}

/** True when `value` is a known NodeLink event type. */
export function isNodeLinkEventType(value: string): value is NodeLinkEventType {
  return (NODELINK_EVENT_TYPES as readonly string[]).includes(value);
}

/** True when `value` is a known cloud→node stream frame type. */
export function isNodeLinkStreamType(value: string): value is NodeLinkStreamType {
  return (NODELINK_STREAM_TYPES as readonly string[]).includes(value);
}
