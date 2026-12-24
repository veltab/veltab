# ADR-0044: Operator lease — a second holder kind beside the human lease

- Status: Accepted
- Date: 2026-12-24
- Related: ADR-0009 (lease held-by-self, watcher truth),
  ADR-0014 (takeover lease), ADR-0042 (live-session state
  model)

## Context

The operator — the built-in agent that works a profile through
an interactive challenge and hands back — needs to drive a
profile the way a human takeover does: while it works, other
automation must not fight it for the page. The lease model
(ADR-0009/0014) knew exactly one kind of holder, a human, with
a 10-minute heartbeat-renewed lease and a force flag for taking
over from another human.

Giving the operator that same lease unchanged would be wrong in
both directions. An operator that can force-acquire could
displace a human who just took control to deal with the very
challenge the operator failed on. And a 10-minute lease is far
longer than a challenge attempt runs: a crashed operator would
block the profile for the full TTL. The operator also needs the
opposite guarantee from the human one — when a human takes
control mid-attempt, the operator must lose the lease
immediately and stop, not at the next expiry.

## Decision

1. **Holder kinds.** Lease state carries `holderKind: "human" |
   "operator"` on both state shapes in `packages/browser`
   (`LeaseEntryState`, `LeaseState`). The field is optional in
   stored state; states written before this ADR read as
   `"human"`, so no stored lease changes meaning. The wire
   snapshot (`LeaseSnapshot`) carries the kind of the active
   holder so consumers can tell an operator session from a
   human one; holder ids stay private as before (ADR-0009).
2. **One decision function.** Mutual exclusion and preemption
   live in a single pure function, `acquireDecision()`, which
   both state shapes' acquire paths use, so the editions cannot
   drift:
   - a free or expired lease, and the current holder itself,
     always acquire (renewal);
   - an operator never displaces anyone — not a human, not
     another operator — and the force flag does not change
     that: there is no operator force-acquire;
   - a human preempts an active operator lease
     unconditionally and immediately, with no force flag; the
     operator lease is revoked;
   - human over human is unchanged: refused unless `force`
     (the dual-window, account-level semantics of ADR-0009/0014
     are untouched, as is automation with no lease).
3. **Operator TTL and heartbeat.** An operator lease lasts
   **2 minutes** (`OPERATOR_LEASE_TTL_MS`), renewed by
   heartbeat. The operator heartbeats every **20 seconds**
   (`OPERATOR_HEARTBEAT_MS`) while it works, so the TTL
   tolerates five missed beats before the lease lapses on its
   own. Heartbeats extend by the holder kind's own TTL on both
   shapes; a human lease keeps its 10-minute `leaseMinutes`
   lifetime.
4. **Preemption is an event.** When a human acquire revokes an
   operator lease, the acquire result reports it
   (`preemptedOperator`) and the in-memory manager fires
   `onOperatorPreempted` alongside the existing
   `onHumanAcquire`, so the server can stop the operator's
   session and drop its connections in the same moment it drops
   automation for a human takeover. An operator lease that
   merely expires raises no event — there is nothing left to
   stop.
5. **The operator acts only under this lease.** Operator page
   operations require holding the operator lease for that
   profile; without it the operator is a watcher like any other
   automation. Wiring the operator session to
   `LeaseManager.tryAcquireOperator` / the cloud acquire path is
   the consuming change, not this one.

## Consequences

- A human is never blocked by the operator for longer than it
  takes to click Take over, and never needs a force flag to
  reclaim a profile from it.
- A dead operator blocks a profile for at most 2 minutes.
- Two operators can never hold the same profile; a second
  operator session is refused with the current holder reported
  back, in the existing refusal shape.
- Takeover metering on the cloud shape treats a preemption as a
  fresh lease span (new `holderSince`), the same as any fresh
  acquire.
