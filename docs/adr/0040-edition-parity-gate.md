# 0040 — Edition parity gate in the contract check

Status: accepted (2026-12-23).

## Context

The open-source edition is the complete product base; the hosted
edition only adds commercial services on top. In practice the two
drifted apart: user features landed in the hosted edition's API
and console first, the shared console's capability flags stayed
off in the self-hosted adapter, and nothing failed anywhere — the
gap was only ever found by manual audit. A 2026-12-23 audit found
14 such product gaps (secure store, proxy library, managed API
keys, backup password encryption, runtime insights, notify
webhook, the Firefox Playwright endpoint, and seven
capability-gated surfaces). All 14 are closed; this decision is
about never drifting again.

The feature matrix (`packages/contract/feature-matrix.json`)
existed but could not serve as the gate: it registered the
open-source edition only, most entries still carried stale
"rebuild in progress" statuses from before the TypeScript port
landed, and no check compared the two editions or the console
adapter against it.

## Decision

- **The matrix registers both editions.** Every user-facing
  feature carries its per-edition status (`done | na | planned`,
  reason required unless done, evidence string required when
  done and verified against that edition's code whenever its tree
  is checked). Matrix version bumps to 3. Stale statuses were
  corrected against the code as part of this change; an entry may
  only claim `done` with an evidence string the existing matrix
  check can find.
- **Commercial exemptions live on the feature.** A feature the
  hosted edition delivers but the open-source edition must not
  carry is registered with `oss.status = "na"` plus an
  `exemption` record: `{ decided: "YYYY-MM-DD", reason }`. The
  exempt classes are the commercial services decided on
  2026-12-23 — plans/quotas and usage presentation,
  subscriptions and payments, resident-slot entitlements,
  platform administration, the hosted account system — plus the
  two scope decisions of the same date: the self-hosted edition
  keeps a single-admin model (no local user/role management UI),
  and the multi-node control plane (placement, migration,
  failover) stays hosted-only.
- **The contract check enforces parity** (sections 5 and 6 of
  `packages/contract/scripts/check.ts`, which the root gate runs
  in both its fast and full forms, so CI runs it on every PR):
  1. `cloud.status = done` requires `oss.status = done`, or a
     valid exemption. The failure names the feature.
  2. An exemption is valid only with a decision date, a reason,
     and `oss.status = "na"`.
  3. Every `BrowserCapabilities` flag is mapped in the check to
     the feature it gates; an unmapped new flag fails the check.
     The self-hosted adapter's flag values must equal the mapped
     feature's open-source done-ness (the event stream, switched
     by passing a WebSocket factory instead of a flag, is checked
     the same way). The failure names the capability and the
     feature.

## Consequences

- Landing a user feature in the hosted edition now has a
  mechanical counterpart here: register the feature in the
  matrix; the gate stays red until the open-source edition ships
  it or an exemption is recorded with its decision date.
- Adding a console capability flag forces a matrix registration
  in the same change.
- The matrix is load-bearing documentation: its statuses are
  either evidence-verified (done) or reason-carrying (na /
  planned), and the parity sections fail on contradiction with
  the adapter, so it can no longer silently rot the way the
  version-2 matrix did.
