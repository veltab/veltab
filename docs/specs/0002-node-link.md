# NodeLink v1 — node↔cloud protocol specification

Status: frozen for MVP implementation. The contract types
live in `packages/contract/src/node-link.ts`; this document and that
module must agree name-for-name.

## 1. Transport & framing

NodeLink v1 runs over a **node-initiated WSS** control channel. The
node dials the cloud, and the cloud never dials the node for control
traffic. Data-plane traffic (watch, takeover, CDP, automation bridge)
is relayed over this channel (see §15), not a separate tunnel.

Every WebSocket message is **one JSON object** — no batching and no
binary frames. The serialized frame is capped at
`NODELINK_LIMITS.maxFrameBytes` (1 MiB).

The envelope is `NodeLinkFrame`:

| Field | Type | Meaning |
| --- | --- | --- |
| `type` | `string` | Frame type: a command, event, or session frame name. |
| `id` | `string?` | Request/response pairing id. Present on requests and responses, absent on events. |
| `ts` | `number` | Unix epoch milliseconds when the frame was signed (integer). |
| `nonce` | `string` | base64url (no padding) 16 random bytes, unique inside the timestamp window. |
| `payload` | `unknown` | Type-specific payload. |
| `sig` | `string` | base64url (no padding) Ed25519 signature, 64 bytes. |

Frame shapes:

- `NodeLinkRequestFrame<P>`: `Omit<NodeLinkFrame, "payload">` with
  `id: string` and `payload: P`. Cloud→node commands are requests.
- `NodeLinkResponseFrame<P>`: `Omit<NodeLinkFrame, "payload">` with
  `id: string` and `payload: NodeLinkResult<P>`. A response carries the
  **same `type` and `id`** as its request.
- `NodeLinkEventFrame<P>`: `Omit<NodeLinkFrame, "id" | "payload">` with
  `payload: P`. Events have no `id`.
- `NodeLinkResult<P>` is either `{ ok: true; result: P }` or
  `{ ok: false; error: NodeLinkFrameError }`.

Session frames have no request/response pairing id:

- `hello` — a request frame (it has an `id`); the first frame after
  connect. Payload `NodeLinkHelloPayload`, result `NodeLinkHelloResult`.
- `heartbeat` — node→cloud session frame with no `id`. Payload
  `NodeLinkHeartbeatPayload`.
- `events.ack` — cloud→node session frame with no `id`. Payload
  `NodeLinkEventsAckPayload`.

## 2. Canonical serialization

Signing must cover the same bytes on both sides, so payloads are
canonicalized with `canonicalJson(value: unknown): string` before
hashing:

- Object keys are sorted ascending by UTF-16 code-unit order (the
  default JavaScript string comparison), recursively. Nested objects
  use the same rule.
- Arrays keep their order. Each item is canonicalized recursively.
- `undefined` object properties are omitted entirely.
- `undefined` array items serialize as `null`. A top-level `undefined`
  also serializes as `null`.
- Numbers must be safe integers (`Number.isSafeInteger`). Throw
  `TypeError` on a non-integer, non-finite, or unsafe number, and on
  `bigint`, `function`, or `symbol` values.
- Strings, booleans, and `null` serialize per `JSON.stringify`.

Examples:

- `canonicalJson({b:1,a:{d:[1,2],c:"x"}})` →
  `{"a":{"c":"x","d":[1,2]},"b":1}`
- `canonicalJson(null)` → `null`
- `canonicalJson({})` → `{}`

## 3. Signing

Frames are signed with **Ed25519 in both directions**:

- Node frames (hello, responses, events, heartbeat) use the node's
  Ed25519 key pair generated at registration. The private key never
  leaves the node.
- Cloud frames (commands, `events.ack`) use the platform signing key.
  The platform public key and its key id (`platformKeyId`) arrive in
  the `RegisterNodeResponse`; the key is rotated via `node.update`
  (`platformPublicKey`, `platformKeyId`). A rotation demotes the
  outgoing key to a previous slot that stays trusted — for frames
  and for stream tokens — until a later `node.update` retires it
  (`platformRetireKeyId`), so rotation never drops in-flight
  material signed with the outgoing key.

`nodeLinkPayloadHash(payload)` is
`sha256Hex(canonicalJson(payload ?? null))`, where `sha256Hex(text)` is
SHA-256 over the UTF-8 encoding of `text`, lowercase hex.

The signing input is exactly five lines joined by `\n` (U+000A), with
**no trailing newline**:

```text
veltab-nodelink-v1
<type>
<ts as decimal integer>
<nonce>
<nodeLinkPayloadHash(payload)>
```

The first line is `NODELINK_SIGNING_DOMAIN`. The Ed25519 signature is
over the UTF-8 bytes of this string; `nodeLinkSigningInput(frame)`
constructs it.

Worked example (the contract test vector): for
`{ type: "heartbeat", ts: 1766332800000, nonce: "AAECAwQFBgcICQoLDA0ODw", payload: {} }`
the payload hash is
`44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a`
(SHA-256 of `{}`) and the signing input is:

```text
veltab-nodelink-v1
heartbeat
1766332800000
AAECAwQFBgcICQoLDA0ODw
44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a
```

Receiver verification order:

1. **Frame size** — reject a serialized frame over
   `NODELINK_LIMITS.maxFrameBytes` (`NODELINK_FRAME_TOO_LARGE`).
2. **Type known** — the type must be a known command, event, or
   session frame (`NODELINK_UNKNOWN_TYPE` otherwise).
3. **Timestamp window** — `ts` must be within
   `NODELINK_LIMITS.clockSkewMs` of receiver time
   (`NODELINK_TIMESTAMP_SKEW`).
4. **Nonce unseen** — the nonce must not already be in the receiver's
   window cache (`NODELINK_NONCE_REPLAY`).
5. **Signature valid** — recompute the signing input from the received
   `type`, `ts`, `nonce`, and parsed `payload`; verify `sig` against the
   peer's Ed25519 public key (`NODELINK_SIGNATURE_INVALID`).

Only after all five checks pass may the frame be processed or its
nonce recorded.

## 4. Replay protection

- Signatures cover `ts`, so the receiver accepts only timestamps within
  ±5 minutes: `NODELINK_LIMITS.clockSkewMs` = `300_000` ms.
- `nonce` is 16 random bytes encoded as base64url without padding. It
  must be unique inside the timestamp window.
- The receiver keeps seen nonces for at least the window duration
  (2 × `clockSkewMs`) and rejects any repeat with
  `NODELINK_NONCE_REPLAY`.
- Event `seq` deduplication is separate and is specified in §9.

## 5. Session lifecycle

1. The node opens the WSS connection and sends a **`hello`** request.
   `hello` **must be the first frame**; nothing else is accepted before
   it. Its payload is `NodeLinkHelloPayload`: `agentVersion`,
   `protocolVersion`, `engines` (`NodeLinkEngineInfo[]` with `id`,
   `version`, `available`), `arch` (`NodeLinkArch`: `amd64` or
   `arm64`), `os`, `capacity` (`NodeLinkCapacity`: `maxProfiles`,
   `running`, `freeSlots`), `caps` (`NodeLinkCaps`:
   `dataPersistsWhenStopped`, `rawTcp`), and `imagesPresent`.
2. The cloud answers the `hello` request with a `NodeLinkResult` whose
   result is `NodeLinkHelloResult`: `accepted: true`, `protocolVersion`,
   `minProtocolVersion`, `platformKeyId`, `serverTime`, and
   `assignments` — the ownership table of
   `NodeLinkOwnershipAssignment` entries (`profileId`, `ownershipEpoch`,
   `state`).
3. The node reconciles its local runtime state against `assignments`
   per §7 and emits the `node.reconciled` event.
4. Only after `node.reconciled` is sent may the cloud send commands.
   Commands sent before hello completion are a protocol error
   cloud-side; a node that has not completed hello/reconciliation
   answers commands with `NODELINK_NOT_RECONCILED`.
5. The node sends a `heartbeat` every `heartbeatIntervalSeconds` (30 s,
   `NODELINK_LIMITS.heartbeatIntervalSeconds`). Payload
   `NodeLinkHeartbeatPayload`: `running` (entries with `profileId`,
   `since`), `runningCount`, `freeSlots`, and optional `loadHint`
   (`memoryFreeMb?`).
6. On any capability change the node emits a `capabilities` event with
   `NodeLinkCapabilitiesPayload` fields (`engines`, `capacity`, `caps`,
   `imagesPresent`) plus `seq`.
7. The cloud acknowledges processed events with `events.ack`
   (`NodeLinkEventsAckPayload`: `ackedSeq`).
8. On reconnect the node performs a full `hello` again and resends
   unacknowledged events per §9.

Cloud-side liveness judgement, for context: a node with no heartbeat
for 90 s is **suspect**; at 5 minutes it is **offline**. This triggers
the failover flow (ownership seizure and recovery) outside this
channel.

## 6. Version negotiation

`protocolVersion` is an integer. `NODELINK_PROTOCOL_VERSION` is 1 and
`NODELINK_MIN_PROTOCOL_VERSION` is 1.

- `hello` carries the node's `protocolVersion`.
- `RegisterNodeResponse` and `NodeLinkHelloResult` both carry the
  cloud's current `protocolVersion` and `minProtocolVersion`.
- A node below `minProtocolVersion` is still connected but is served
  only `heartbeat` and `node.drain`; the admin console flags it
  version-too-old. Commands outside that set fail with
  `NODELINK_PROTOCOL_VERSION_UNSUPPORTED`.
- There is no silent downgrade of either side's protocol version.

## 7. ownershipEpoch and reconciliation

The cloud control plane is the only source of truth for profile
ownership and placement. `ownershipEpoch` is a monotonically
increasing integer per profile.

- `instance.start` and `profile.start` carry `ownershipEpoch`.
- The node stores the highest epoch seen per profile and **must reject**
  a start whose epoch is lower with `NODELINK_STALE_EPOCH`. An equal
  epoch is an idempotent retry and is accepted.
- On `hello` the cloud sends the assignment table
  (`NodeLinkOwnershipAssignment` with `profileId`, `ownershipEpoch`,
  `state`). Reconcile rules:
  - Assignment exists and its epoch matches local state → **keep** the
    local runtime state.
  - Assignment is gone or its epoch moved → **destroy** the local
    runtime state. Data is **not** merged back; write an `audit` entry,
    then delete.
  - A local instance with no assignment → **orphan**: destroy it and
    write an `audit` entry.
- The node reports the outcome in the `node.reconciled` event (`kept`,
  `destroyed`, `orphansDestroyed`) and only then is considered online.

`NodeLinkProfileState` values are `stopped`, `starting`, `running`,
`stopping`, and `failed`.

## 8. Commands

Commands are cloud→node request/response frames (request and response
share `type` and `id`). `NODELINK_COMMAND_TYPES` has 27 entries. Each
request payload is keyed in `NodeLinkCommandPayloads`; each result is
keyed in `NodeLinkCommandResults`.

| Command | Payload | Result | Maps to |
| --- | --- | --- | --- |
| `instance.start` | `{ spec: NodeLinkInstanceSpec; guest: GuestSpec; ownershipEpoch: number }` | `NodeLinkInstance` | `Runtime.start` |
| `instance.stop` | `{ ref: string }` | `NodeLinkAckResult` | `Runtime.stop` |
| `instance.inspect` | `{ ref: string }` | `NodeLinkInstance \| null` | `Runtime.inspect` |
| `instance.remove` | `{ ref: string }` | `NodeLinkAckResult` | `Runtime.remove` |
| `instance.list` | `{ labels?: Record<string, string> }` | `{ instances: NodeLinkInstance[] }` | `Runtime.list` |
| `profile.create` | `{ profile: NodeLinkProfileRecord }` | `{ profile: NodeLinkProfileRecord }` | `BrowserService.create` |
| `profile.update` | `{ profileId: string; patch: NodeLinkProfilePatch }` | `{ profile: NodeLinkProfileRecord }` | `BrowserService.update` |
| `profile.remove` | `{ profileId: string; deleteData: boolean }` | `NodeLinkAckResult` | `BrowserService.remove` |
| `profile.start` | `{ profileId: string; ownershipEpoch: number; startUrl?: string \| null }` | `{ profileId: string; state: NodeLinkProfileState }` | `BrowserService.start` |
| `profile.stop` | `{ profileId: string }` | `{ profileId: string; state: NodeLinkProfileState }` | `BrowserService.stop` |
| `profile.clone` | `{ profileId: string; newProfileId: string; displayName: string }` | `{ profile: NodeLinkProfileRecord }` | `BrowserService.clone` |
| `snapshot.create` | `{ profileId: string; label: string; ownershipEpoch: number; upload: NodeLinkPresignedTransfer }` | `{ name: string; sizeBytes: number; sha256: string; createdAt: string }` | `ProfileData.readAll` + `BlobStore.put` via presigned PUT |
| `snapshot.restore` | `{ profileId: string; name: string; ownershipEpoch: number; download: NodeLinkPresignedTransfer; sizeBytes: number; sha256: string }` | `NodeLinkAckResult` | presigned GET + `ProfileData.restore` |
| `snapshot.list` | `{ profileId: string }` | `{ snapshots: { name: string; sizeBytes: number; createdAt: string }[] }` | `BrowserService.listSnapshots` |
| `snapshot.delete` | `{ profileId: string; name: string }` | `NodeLinkAckResult` | `BrowserService.deleteSnapshot` |
| `data.listExtensions` | `{ profileId: string }` | `{ extensions: { name: string; enabled?: boolean }[] }` | `ProfileData.listExtensions` |
| `data.installExtension` | `{ profileId: string; name: string; contentBase64: string }` | `{ name: string }` | `ProfileData.installExtension` |
| `data.removeExtension` | `{ profileId: string; name: string }` | `NodeLinkAckResult` | `ProfileData.removeExtension` |
| `data.listDownloads` | `{ profileId: string }` | `{ downloads: { filename: string; sizeBytes: number }[] }` | `ProfileData.listDownloads` |
| `data.download` | `{ profileId: string; filename: string }` | `{ filename: string; contentBase64: string }` | `ProfileData.download` |
| `data.upload` | `{ profileId: string; name: string; contentBase64: string }` | `NodeLinkAckResult` | `ProfileData.upload` |
| `data.diskUsage` | `{ profileId: string }` | `{ totalMb: number; cacheMb: number }` | `ProfileData.diskUsage` |
| `data.cleanCache` | `{ profileId: string }` | `{ ok: boolean; freedBytes?: number }` | `ProfileData.cleanCache` |
| `data.logs` | `{ profileId: string }` | `{ logs: string }` | `ProfileData.logs` |
| `session.tick` | `{ decisions: NodeLinkTickDecision[] }` | `{ applied: string[] }` | `BrowserService.tick` decisions computed cloud-side |
| `node.drain` | `{ reason?: string }` | `{ draining: true; runningCount: number }` | Stop accepting new profiles, report running count |
| `node.update` | `{ latestAgentVersion: string; platformPublicKey?: string; platformKeyId?: string; platformRetireKeyId?: string }` | `{ agentVersion: string; updateAvailable: boolean }` | Version notice + optional platform key rotation / retirement |

Shared payload/result shapes:

- `NodeLinkInstanceSpec`: `ref`, `image`, optional `platform`,
  `env`, `labels`, optional `resources` (`NodeLinkResources | null`:
  integer `vcpuMilli` / `memoryMib` / `diskMb` — vCPU travels as
  milli-units because the signing canonical form is integers-only),
  optional `placement`.
- `NodeLinkInstance`: `ref`, `image`, `running`, optional `startedAt`,
  `labels`.
- `NodeLinkProfileRecord`: `id`, `displayName`, `seed`, `timezone`,
  `language`, `proxyUri`, `engine`, `platform`, `screenOverride`,
  `extensions`, `kasmPassword`, `tags`, `startUrl`,
  `cameraPassthrough`, `idleStopMinutes`, optional `autoSnapshotHours`,
  optional `pinned`, optional `resident`, `createdAt`. This channel is
  node-only and carries server-side secrets (`kasmPassword`) that the
  public wire resource never does.
- `NodeLinkProfilePatch` (all optional): `displayName`, `timezone`,
  `language`, `proxyUri`, `tags`, `startUrl`, `platform`,
  `screenOverride`, `cameraPassthrough`, `idleStopMinutes`,
  `autoSnapshotHours`, `resident`, `pinned`.
- `NodeLinkAckResult`: `{ ok: true }`.
- `NodeLinkTickDecision`: `profileId`, `action` (`"stop"`,
  `"restart"`, or `"snapshot"`), `reason`. Decisions are computed
  cloud-side; **the node never decides to stop a profile on its own**.
- `NodeLinkPresignedTransfer`: `url`, `expiresAt`. It is a single-use
  presigned URL (PUT for upload, GET for download) with lifetime
  ≤ 15 minutes.
- `snapshot.create` returns `name`, `sizeBytes`, `sha256`, `createdAt`;
  the blob itself goes to the presigned PUT `url` and the
  `snapshot.done` event confirms the upload landed.
- `session.tick` returns `applied`: profile ids whose decision was
  applied.

`data.*` commands are a **fallback only**: the primary path is the
in-image sidecar over the data channel. Binary content rides base64
(`contentBase64`) and is capped by
`NODELINK_LIMITS.maxDataPayloadBytes` (256 KiB).

`node.drain` makes the node stop accepting new profiles and report
`runningCount`. `node.update` is a version notice plus optional
platform key rotation; the cloud never pushes or executes an upgrade.

**`Runtime.connect` has no command**: data-plane traffic (watch,
takeover, CDP, bridge) is relayed over this channel (see §15), not a
separate tunnel.

Per-command timeouts: `NODELINK_LIMITS.requestTimeoutMs` (30 s) by
default; `NODELINK_LIMITS.snapshotRequestTimeoutMs` (120 s) for
`snapshot.create` and `snapshot.restore`.

## 9. Events

Events are node→cloud frames with no `id`. `NODELINK_EVENT_TYPES` has
8 entries. Every event payload is keyed in `NodeLinkEventPayloads` and
extends `{ seq: number }`.

| Event | Payload summary | Notes |
| --- | --- | --- |
| `capabilities` | `NodeLinkCapabilitiesPayload & { seq }`: `engines`, `capacity`, `caps`, `imagesPresent`, `seq` | Emitted on any capability change. |
| `node.reconciled` | `seq`, `kept`, `destroyed`, `orphansDestroyed` | Reconcile outcome after hello; node is online only after this. |
| `profile.stateChanged` | `seq`, `profileId`, `state`, optional `reason`, `at` | Lifecycle transitions. |
| `profile.calibrated` | `seq`, `profileId`, optional `exitIp`, `timezone`, `language`, optional `region`, optional `chromeVersion`, `at` | Facts only; the pin decision stays in the cloud calibration layer. |
| `instance.crashed` | `seq`, `profileId`, `ref`, optional `exitCode`, optional `reason`, `at` | Runtime reported a crashed instance. |
| `snapshot.done` | `seq`, `profileId`, `name`, `sizeBytes`, `sha256`, `ownershipEpoch`, `at` | Confirms the snapshot upload landed. |
| `metering.edge` | `seq`, `profileId`, `edge` (`"started"` or `"stopped"`), `at`, `ownershipEpoch`, optional `egressBytesTotal` | Edge facts only; durations are settled cloud-side from heartbeat witness. |
| `audit` | `seq`, `entries`: `NodeLinkAuditEntry[]` | Each `NodeLinkAuditEntry` has `at`, `commandType`, `commandId`, `result` (`"ok"` or `"error"`), optional `reason`. |

`seq` semantics:

- Per-node monotonic uint53-safe integer, persisted across restarts.
- Starts at 1 and is never reused.
- The node keeps unacknowledged events up to
  `NODELINK_LIMITS.maxEventResendBuffer` (1000), oldest-first.
- After reconnect the node resends unacknowledged events in `seq`
  order.
- The cloud deduplicates by `(nodeId, seq)` and advances the ack
  watermark via `events.ack` (`ackedSeq`).

## 10. Registration

Registration is an HTTP call, not a frame:
`POST /v1/nodes:register` (AIP resource style custom method).

`RegisterNodeRequest`:

| Field | Type | Meaning |
| --- | --- | --- |
| `registrationToken` | `string` | One-shot `vtr_…` token; cloud stores only its SHA-256 hash. |
| `publicKey` | `string` | base64url Ed25519 public key, 32 bytes. |
| `name` | `string?` | Optional; defaults to the node hostname cloud-side. |
| `agentVersion` | `string` | Node agent version. |
| `protocolVersion` | `number` | Node protocol version. |
| `arch` | `NodeLinkArch` | `amd64` or `arm64`. |
| `os` | `string` | Node operating system. |
| `engines` | `NodeLinkEngineInfo[]` | Reported engines (`id`, `version`, `available`). |

`RegisterNodeResponse`:

| Field | Type | Meaning |
| --- | --- | --- |
| `nodeId` | `string` | Assigned node id. |
| `hostname` | `string` | Display identifier derived from the node id, `n-<node-id>.veltab.app`. Display only: not registered in DNS, no tunnel is provisioned for it. |
| `platformPublicKey` | `string` | base64url Ed25519 platform signing public key. |
| `platformKeyId` | `string` | Platform signing key id. |
| `protocolVersion` | `number` | Current cloud protocol version. |
| `minProtocolVersion` | `number` | Oldest node protocol the cloud still serves. |
| `heartbeatIntervalSeconds` | `number` | Heartbeat period (30). |

The token is one-shot: an invalid, expired, or already-used token fails
with `401 UNAUTHENTICATED` and reason
`NODE_REGISTRATION_TOKEN_INVALID`. That reason is
**registration-only and HTTP-layer** — it is not a frame error reason
and does not appear in `NODELINK_ERROR_REASONS`.

The node generates its Ed25519 key pair locally; the private key never
leaves the node and is stored with file mode `0600`. The response
returns the display hostname `n-<node-id>.veltab.app`, derived from
the node id; it is not registered in DNS and no tunnel is
provisioned. After registration the node reconnects using its key
pair only — no bearer credential exists in v1.

## 11. Errors

Frame errors use the AIP-193 shape `NodeLinkFrameError`:

| Field | Type | Meaning |
| --- | --- | --- |
| `code` | `number` | HTTP-style status code from the table below. |
| `status` | `string` | google.rpc canonical name, e.g. `FAILED_PRECONDITION`. |
| `reason` | `NodeLinkErrorReason` | Machine-readable reason from `NODELINK_ERROR_REASONS`. |
| `message` | `string` | Human-readable description. |

`NodeLinkResult<P>` carries `{ ok: false; error: NodeLinkFrameError }`
on failure, or `{ ok: true; result: P }` on success.

| Reason | Code | Status |
| --- | --- | --- |
| `NODELINK_SIGNATURE_INVALID` | 401 | `UNAUTHENTICATED` |
| `NODELINK_TIMESTAMP_SKEW` | 401 | `UNAUTHENTICATED` |
| `NODELINK_NONCE_REPLAY` | 401 | `UNAUTHENTICATED` |
| `NODELINK_PROTOCOL_VERSION_UNSUPPORTED` | 412 | `FAILED_PRECONDITION` |
| `NODELINK_NOT_RECONCILED` | 412 | `FAILED_PRECONDITION` |
| `NODELINK_STALE_EPOCH` | 412 | `FAILED_PRECONDITION` |
| `NODELINK_FRAME_TOO_LARGE` | 400 | `INVALID_ARGUMENT` |
| `NODELINK_UNKNOWN_TYPE` | 400 | `INVALID_ARGUMENT` |
| `NODELINK_INVALID_PAYLOAD` | 400 | `INVALID_ARGUMENT` |
| `NODELINK_PROFILE_NOT_FOUND` | 404 | `NOT_FOUND` |
| `NODELINK_INSTANCE_NOT_FOUND` | 404 | `NOT_FOUND` |
| `NODELINK_SNAPSHOT_NOT_FOUND` | 404 | `NOT_FOUND` |
| `NODELINK_CAPACITY_EXCEEDED` | 429 | `RESOURCE_EXHAUSTED` |
| `NODELINK_RATE_LIMITED` | 429 | `RESOURCE_EXHAUSTED` |
| `NODELINK_DRAINING` | 503 | `UNAVAILABLE` |
| `NODELINK_INTERNAL` | 500 | `INTERNAL` |

An unknown frame type yields `NODELINK_UNKNOWN_TYPE`. Malformed JSON
or an oversize frame closes the connection with WebSocket close code
`1009`, after a best-effort error frame when the frame was parseable.

## 12. Limits

`NODELINK_LIMITS`:

| Limit | Value | Rationale |
| --- | --- | --- |
| `maxFrameBytes` | `1_048_576` | 1 MiB serialized frame cap; control payloads are metadata and bulk bytes ride the data/snapshot channels. |
| `maxDataPayloadBytes` | `262_144` | 256 KiB cap for `data.*` base64 fallback payloads; the sidecar direct path is primary and fallback is for small files only. |
| `heartbeatIntervalSeconds` | `30` | Session liveness cadence; drives the 90 s suspect / 5 min offline judgement. |
| `clockSkewMs` | `300_000` | ±5 min signature timestamp window; bounds replay cache lifetime. |
| `requestTimeoutMs` | `30_000` | Default per-command timeout. |
| `snapshotRequestTimeoutMs` | `120_000` | Longer timeout for `snapshot.create` and `snapshot.restore` blob transfers. |
| `maxEventResendBuffer` | `1_000` | Unacked events kept for resend, oldest-first; bounds node memory. |
| `maxFramesPerMinute` | `600` | Per node, either direction, excluding heartbeat; two orders above steady-state heartbeat+events for a full node. |

## 13. Security notes

- The cloud database holds only node **public keys**. A database leak
  does not allow node impersonation because the private key never
  leaves the node (file mode `0600`).
- The platform signing key is rotated via `node.update`, which carries
  `platformPublicKey` and `platformKeyId`; nodes track the key id so
  rotation is explicit. The rotated-out key stays trusted as the
  previous key until the cloud retires it by id
  (`platformRetireKeyId`); only the previous slot can be retired, so
  a stale retire can never untrust the active key. A node that was
  offline for a whole rotation (announce and retire) can no longer
  verify cloud frames and must re-register — the registration
  response carries the current key.
- Revocation is cloud-side: the cloud marks a node key dead, and the
  next frame from that node fails signature verification.
- Nodes hold no long-lived cloud credentials. Snapshot/restore blobs
  move over single-use presigned URLs valid for at most 15 minutes.
- `NodeLinkProfileRecord` carries server-side secrets such as
  `kasmPassword`; they are node-only, never logged, and never returned
  on the public wire resource.

## 14. Conformance index

Every public type, function, and constant in
`packages/contract/src/node-link.ts`:

| Name | Kind | Section |
| --- | --- | --- |
| `NODELINK_PROTOCOL_VERSION` | constant | §6 |
| `NODELINK_MIN_PROTOCOL_VERSION` | constant | §6 |
| `NODELINK_SIGNING_DOMAIN` | constant | §3 |
| `NODELINK_LIMITS` | constant | §12 |
| `NODELINK_ERROR_REASONS` | constant | §11 |
| `NODELINK_COMMAND_TYPES` | constant | §8 |
| `NODELINK_EVENT_TYPES` | constant | §9 |
| `canonicalJson` | function | §2 |
| `sha256Hex` | function | §3 |
| `nodeLinkPayloadHash` | function | §3 |
| `nodeLinkSigningInput` | function | §3 |
| `isNodeLinkCommandType` | function | §8 |
| `isNodeLinkEventType` | function | §9 |
| `NodeLinkArch` | type | §5, §10 |
| `NodeLinkEngineInfo` | type | §5, §9, §10 |
| `NodeLinkCapacity` | type | §5, §9 |
| `NodeLinkCaps` | type | §5, §9 |
| `NodeLinkProfileState` | type | §7, §8, §9 |
| `NodeLinkInstance` | type | §8 |
| `NodeLinkInstanceSpec` | type | §8 |
| `NodeLinkProfileRecord` | type | §8 |
| `NodeLinkProfilePatch` | type | §8 |
| `NodeLinkAckResult` | type | §8 |
| `NodeLinkFrame` | type | §1 |
| `NodeLinkRequestFrame` | type | §1 |
| `NodeLinkResponseFrame` | type | §1 |
| `NodeLinkResult` | type | §1, §11 |
| `NodeLinkEventFrame` | type | §1 |
| `NodeLinkFrameError` | type | §11 |
| `NodeLinkErrorReason` | type | §11 |
| `NodeLinkHelloPayload` | type | §5 |
| `NodeLinkOwnershipAssignment` | type | §5, §7 |
| `NodeLinkHelloResult` | type | §5, §6 |
| `NodeLinkHeartbeatPayload` | type | §5 |
| `NodeLinkCapabilitiesPayload` | type | §5, §9 |
| `NodeLinkEventsAckPayload` | type | §5, §9 |
| `NodeLinkCommandType` | type | §8 |
| `NodeLinkCommandPayloads` | type | §8 |
| `NodeLinkTickDecision` | type | §8 |
| `NodeLinkPresignedTransfer` | type | §8, §13 |
| `NodeLinkCommandResults` | type | §8 |
| `NodeLinkEventType` | type | §9 |
| `NodeLinkEventPayloads` | type | §9 |
| `NodeLinkAuditEntry` | type | §9 |
| `RegisterNodeRequest` | type | §10 |
| `RegisterNodeResponse` | type | §10 |

## 15. Addendum: NodeLink data relay (WP6-B)

Root cause: Cloudflare Workers `fetch()` subrequests cannot reach a
same-account Cloudflare Tunnel public hostname (`CNAME` to
`cfargotunnel.com`), so every Worker-originated node data-plane request
(takeover/CDP, host channel, cloud-side page operations) failed
at the edge. The NodeLink data relay carries cloud→node data-plane
traffic over the agent-initiated NodeLink WSS control channel instead;
the agent executes it against its own loopback data plane, whose
stream-token verification is unchanged.

This addendum extends the contract shapes in
`packages/contract/src/node-link.ts` without changing the protocol
version. Where §8, §9, §12, and §14 predate this addendum, this section
is authoritative for the added surface.

### 15.1 Data relay commands

`NODELINK_COMMAND_TYPES` gains two commands (29 entries total):

| Command | Payload | Result | Maps to |
| --- | --- | --- | --- |
| `data.fetch` | `{ profileId: string; port: number; method: string; path: string; headers: [string, string][]; bodyBase64?: string; bodyChunks?: number }` | `{ status: number; headers: [string, string][]; bodyBase64?: string; bodyChunks?: number }` | Loopback HTTP request at `http://127.0.0.1:<agentPort>/proxy/<profileId>/<port><path>` |
| `data.wsOpen` | `{ streamId: string; profileId: string; port: number; path: string; headers: [string, string][] }` | `NodeLinkAckResult` (`{ ok: true }`) | Loopback WebSocket at `ws://127.0.0.1:<agentPort>/proxy/<profileId>/<port><path>` |

`path` is the path plus query string and always starts with `/`.
`headers` are ordered `[name, value]` pairs forwarded verbatim; the
cloud includes the stream-token header (`x-veltab-stream-token`), and
the loopback data plane verifies it exactly as relayed traffic
(profile, port, scope, expiry, key id). The agent strips and adds no
headers.

### 15.2 Stream frames

Cloud→node stream frames carry no `id` and have no result response.
`NODELINK_STREAM_TYPES = ["data.wsData", "data.wsClose",
"data.fetchChunk"]`, `NodeLinkStreamType`, and
`isNodeLinkStreamType(value)` identify them. Their payload shapes are
the same-named event payloads minus `seq` (`NodeLinkStreamPayloads`):

- `data.wsData`: `{ streamId: string; dataBase64?: string; dataText?: string }`
  — exactly one of `dataBase64` or `dataText` is set.
- `data.wsClose`: `{ streamId: string; code?: number; reason?: string }`.
- `data.fetchChunk`: `{ refId: string; index: number; dataBase64: string }`
  — `refId` is the `data.fetch` frame id the chunk belongs to.

The same names are also node→cloud event types in
`NODELINK_EVENT_TYPES` (11 entries total), with `seq` added as for every
other event, so the agent can bridge loopback WebSocket traffic and
trailing fetch chunks back to the cloud. Both directions use the same
signing and replay rules (§3, §4); `verifyInbound` accepts stream frame
types as known types.

These events are **ephemeral**: the agent assigns them the next event
`seq` from the same monotonic counter (so ordering stays sane) but never
persists them in the resend buffer and never acknowledges/retries them.
Frames are sent immediately when the control socket is open and dropped
silently otherwise; stale stream frames never replay after reconnect.
On disconnect the agent closes every open loopback stream and rejects
in-flight fetch body assemblies.

### 15.3 Chunking

`NODELINK_LIMITS.dataChunkBase64Chars = 393_216` (base64 characters per
body chunk); `maxFrameBytes` stays 1 MiB.

- **Request (`data.fetch`)**: the first (or only) body chunk rides
  `payload.bodyBase64`; `payload.bodyChunks` is the total chunk count
  including the first (absent means 1). When `bodyChunks > 1`, the
  remaining chunks arrive as cloud→node `data.fetchChunk` stream frames
  with `refId` = the `data.fetch` frame id and `index` 1..n-1, in order.
  The agent assembles them before executing the loopback fetch; a 30 s
  assembly timeout rejects.
- **Response (`data.fetch`)**: if the base64-encoded response body is
  longer than `dataChunkBase64Chars`, the result carries the first
  chunk in `bodyBase64` and `bodyChunks` = total chunk count. The
  agent then emits the remaining chunks as ephemeral `data.fetchChunk`
  events with `refId` = the `data.fetch` frame id, `index` 1..n-1, in
  order, immediately after the result frame is sent. The client flushes
  them right after sending the result (via the relay's `onResultSent`
  hook); they never precede the result frame.
- **WebSocket (`data.wsOpen`)**: frames are not chunked; each loopback
  message becomes one `data.wsData` event (text as `dataText`, binary
  as base64 in `dataBase64`) and close/error becomes `data.wsClose`.

### 15.4 Rate-limit exemption

Frames whose type starts with `data.` are exempt from
`NODELINK_LIMITS.maxFramesPerMinute`. Data relay frames are
cloud-initiated and stream-heavy, so counting them would throttle
legitimate data-plane traffic; the cloud hub enforces its own side
accordingly. The agent currently enforces no frame-rate limiter; its
behavior stays consistent with the cloud's exemption.

### 15.5 Loopback execution and audit

The agent executes `data.fetch` with the loopback request body
base64-decoded (omitted for `GET`/`HEAD`, with `duplex: "half"` when a
body is present in Node) and executes `data.wsOpen` with a WebSocket
client that supports custom headers. Loopback failures (connection
refused, upstream errors, duplicate `streamId`, etc.) surface as the
standard command error result (`NODELINK_INTERNAL` for loopback
failures; the cloud maps that to 502). Both commands go through the
normal executor path but are not blocked by node drain state (serving
already-running profiles during drain is legitimate). Audit entries
record only command type, command id, and result; payload headers and
bodies are never logged because the stream token travels in headers.

### 15.6 Conformance additions

| Name | Kind | Section |
| --- | --- | --- |
| `NODELINK_STREAM_TYPES` | constant | §15.2 |
| `isNodeLinkStreamType` | function | §15.2 |
| `NodeLinkStreamType` | type | §15.2 |
| `NodeLinkStreamPayloads` | type | §15.2 |
| `data.fetch`, `data.wsOpen` entries in `NODELINK_COMMAND_TYPES` / `NodeLinkCommandPayloads` / `NodeLinkCommandResults` | constant/type | §15.1 |
| `data.wsData`, `data.wsClose`, `data.fetchChunk` entries in `NODELINK_EVENT_TYPES` / `NodeLinkEventPayloads` | constant/type | §15.2 |
| `NODELINK_LIMITS.dataChunkBase64Chars` | constant | §15.3 |
