# 0035 — Self-hosted event stream and notify webhook

Status: accepted (2026-12-23).

## Context

The cloud console stays live through an account event stream
(`GET /v1/account/events`, WebSocket, `profile-upsert` /
`profile-removed` messages) and tells external systems about
lifecycle changes through a signed notify webhook (settings on
`/v1/me`, `:notifyTest`). The self-hosted server had neither:
the shared console fell back to a ≥120s poll, and operators had
no way to receive browser events in their own systems. The
domain layer already anticipated both — `BrowserServiceDeps`
has an `events` EventBus port and the shared http-adapter grows
`subscribeEvents` whenever a host passes a WebSocket factory —
but the local server never injected a bus, `start()`/`stop()`
never emitted, and no local notify implementation existed.

## Decision

- **Event stream.** The local server injects an in-memory
  EventBus into `DefaultBrowserService`; `start()` and `stop()`
  now emit `profile-upserted` like every other lifecycle write.
  An account event hub subscribes once, rebuilds the full wire
  resource for each upsert (the same `toResource` mapping as the
  REST routes) and broadcasts the cloud's exact message shapes
  to sockets upgraded on `GET /v1/account/events` under the
  usual session/API-key identity. Application-level `ping` is
  answered with `pong`, as in the cloud. Lease writes bypass the
  service, so the gateway reports them through a new optional
  `profileChanged` dependency (acquire/release only; heartbeats
  stay on the fallback poll). The local console adapter passes
  the WebSocket factory, turning `subscribeEvents` on; the 120s
  fallback poll remains for a down stream.
- **Notify webhook.** A local delivery engine fires the cloud's
  event set (`profile_started`, `profile_stopped`,
  `lease_force_acquired`, `test`) with the cloud's payload,
  headers and HMAC-SHA256 signature scheme
  (`sha256=<hmac(secret, "<ts>.<body>")>`), configured through
  the same surface as the cloud: settings fields on `/v1/me`
  (GET/PATCH) and `POST /v1/me:notifyTest`. The gateway reports
  lifecycle events through a new optional `notify` dependency,
  fire-and-forget, after the write lands — the same placement
  the cloud uses. The signing secret is sealed at rest
  (AES-256-GCM under a key derived from the server's own
  credentials), never read back; rotation is
  `POST /v1/me:notifySecret`, whose response is the one time the
  plaintext is shown.
- **Self-hosted deltas** (single-admin box; the cloud rules
  guard a multi-tenant service): the webhook URL may be http or
  a LAN address, since the primary use is the operator's own
  systems; delivery adds bounded retries (3 attempts, 1s/5s
  backoff, the cloud's 10s per-attempt timeout) and an
  append-only delivery log exposed at `GET /v1/notifyDeliveries`;
  settings add an enable switch and an event subscription list
  (null = every event). Both deltas are visible in the console's
  notifications page (user menu → Notifications).

## Consequences

- Console list/detail state and controller changes reflect
  within a frame of the write instead of up to two minutes
  later; multi-window operation no longer shows stale holders.
- Webhook receivers verify signatures exactly as they do
  against the cloud; the wire contract is one contract.
- A lost event or a failed publish never fails the write that
  caused it; the fallback poll and the delivery log bound the
  blast radius.
