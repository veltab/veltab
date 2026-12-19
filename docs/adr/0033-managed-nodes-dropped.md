# 0033 — Managed nodes dropped; the cloud runs its own containers

Status: accepted (2026-12-19).

## Context

The product supported attaching self-hosted/BYO Docker nodes to the
cloud: the Go agent registered with the control plane, heartbeated
over a Cloudflare Tunnel, and held a shadow copy of every profile
it ran, kept consistent through create/patch/adopt-by-name/locale
read-back logic. This forced a dual state model (the node's
registry vs the cloud's D1), a per-backend split in every route,
and an engine re-pinning layer — all to serve a placement option
the platform did not operate itself. The research phase has no
self-hosted-node users to carry forward.

## Decision

- Managed/BYO nodes are dropped from the product, with no migration
  path (research phase). The cloud runs profiles exclusively on
  Cloudflare Containers.
- Deleted outright: the node registry, registration tokens and node
  keys, tunnel provisioning, heartbeats, node scheduling and access
  control, the shadow-profile sync, the agent's cloud-node mode
  (`internal/cloudnode`), and the bundled cloudflared. The console
  loses the node picker, node pages, and cross-backend migration.
- The domain stays host-port-shaped (ADR-0030), so the feature can
  return later as a new `BrowserHost` implementation (a remote
  host over a signed protocol) plus capability flags — without
  touching the profile service, the gateway, or the console.
- `docs/specs/0001-node-agent.md` is retired by this ADR; the
  self-hosted server is a standalone single-host product.

## Consequences

- The profile wire resource loses `backend`/`nodeId`; the cloud
  loses the node tables and the migrate feature (forward D1
  migrations drop the columns and tables).
- One placement path, one state machine, one reconciliation loop.
