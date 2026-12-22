# ADR-0018: Orphan container reaping in the watchdog

## Status

Accepted (2026-12-16).

## Context

A verification session once left a hand-started probe container
(`fp-probe2`, created with plain `docker run`, no labels) on a
production node. Nothing in the agent ever reconciled the host's
containers against the profiles it manages, so the leftover sat
there until it wedged the VM's Docker daemon: every Docker call
that touched it hung, and it was finally removed by manually
restarting the whole Colima VM.

Two gaps made that possible:

1. The agent never inventories containers it owns. Containers are
   created per profile and removed on profile delete, but a
   leftover from a crashed create, a manual probe, or a delete
   that raced a dead daemon has no owner and no cleanup path.
2. Container operations on the inventory path had no per-call
   deadline discipline of their own, so a half-wedged daemon
   could stall maintenance work instead of degrading it.

## Decision

The watchdog runs an orphan sweep every 10 minutes (and shortly
after start), reconciling all containers on the host against the
profile store:

- **Ownership rule.** A container is ours iff it carries the
  label `fp.managed-by=veltab` **or** its name has the `fp-`
  prefix. Both legs are needed: agent-created containers have
  both, but the incident container had only the name — a
  label-filtered listing would never even see it. The sweep
  therefore lists containers unfiltered and classifies in code.
  Anything matching neither leg is never touched, however old.
- **Belonging.** A container's profile is its `fp.profile` label,
  falling back to the name suffix after `fp-`. If that profile ID
  is absent from the store, the container is an orphan candidate.
  A container carrying our managed-by label but no determinable
  profile ID is an orphan candidate by construction.
- **Grace period: 1 hour.** A candidate becomes removable only
  after it has been orphaned continuously for an hour. The wait
  is anchored at the later of first observation and — across
  agent restarts — the container's Docker creation time, so a
  restart neither condemns a container created seconds ago nor
  grants a days-old leftover a fresh hour. One hour is far
  beyond any real create/sync skew (seconds) while still
  clearing junk the same day.
- **Bounded removal.** Each sweep removes at most 10 orphans.
  The list call runs under a 20s timeout and each removal under
  a 30s timeout; `Remove` already force-removes. A failed or
  timed-out removal is logged, stays tracked, and is retried on
  the next sweep — it never blocks the watchdog's other duties.
  Detections are logged while in grace; removals are logged and
  written to the audit log (`orphan_container_removed`).

Volumes are deliberately out of scope: an orphaned `fp-data-*`
volume may be the only copy of a profile's data after an
accidental profile-record loss, and disk pressure is a slower,
visible problem than a wedged daemon. Container reaping only.

## Consequences

- Probe and crash leftovers under our naming/labels self-clean
  within about an hour of grace plus one sweep interval.
- A node whose profiles were all deleted still reaps: the sweep
  runs independently of the per-profile health tick, which
  early-returns on an empty profile set.
- The ownership rule is a contract: anything the project starts
  on a node host must use the `fp-` name prefix or the
  `fp.managed-by` label, and nothing outside the agent may use
  either unless it is prepared to be reaped once its profile is
  gone.
