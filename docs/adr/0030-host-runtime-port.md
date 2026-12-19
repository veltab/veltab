# 0030 — The host port: one seam per container runtime

Status: accepted (2026-12-19).

## Context

Every place the product touched a container runtime was concrete:
the Go agent passed a `*dockerapi.Client` deep into services, and
the cloud's container logic lived inside a Durable Object with only
a start/stop-shaped `Placement` interface over the two backends.
Create, inspect, logs, snapshots, and extensions were inlined per
backend. A future runtime (k8s) had nothing to implement against.
The data planes had also forked: the cloud image carries a sidecar
for /data access, while the Go agent used Docker archive/exec APIs.

## Decision

- `@veltab/host` defines the ports both editions depend on:
  - `Runtime` — idempotent start, stop, inspect, remove, list,
    and `connect(ref, service)` returning a `Channel` (HTTP/WS
    fetch plus raw TCP where available).
  - `ProfileData` — the /data plane of one instance (snapshot /
    restore / extensions / downloads / disk / logs).
  - `BlobStore` — named blobs (snapshots, backups). R2 in the
    cloud, the data dir self-hosted.
  - `BrowserHost` — a runtime plus its data access; the single
    argument the `BrowserService` receives.
- The data plane has one implementation, the in-image sidecar
  client; both shipped runtimes use it. New runtimes ship the
  sidecar, not a second data-plane implementation. Persistent
  runtimes (Docker volumes) may add a stopped-data variant.
- Adapters are edition code, never shared packages:
  `host/docker` self-hosted, `host/cloudflare` (Durable Object)
  in the cloud. Each ships with the shared `hostContractTests`
  suite; a new runtime passes the same suite.
- Runtime capability differences are data, not branches:
  `dataPersistsWhenStopped` decides whether the service snapshots
  before stop and restores after start; `rawTcp` decides whether
  byte-level channels exist.
- Session policies (idle stop, health restart, rolling snapshots)
  are pure functions in `@veltab/browser`; schedulers differ per
  edition (timers vs alarms) but decisions cannot drift.

## Consequences

- The cloud is the open-source superset by construction: same
  service, same routes, different adapter + platform policies.
- k8s support later means one adapter plus a volume-backed
  stopped-data variant; nothing else changes.
