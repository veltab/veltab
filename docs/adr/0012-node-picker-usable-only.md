# ADR-0012: Create-dialog node picker offers usable nodes only

Status: accepted (2026-12-15).

## Context

The create-browser dialog listed every node the adapter
returned, rendering unusable ones (offline, admin-disabled,
full) as greyed-out items labelled "offline". Users could not
tell which node to pick, and dead options read as product
clutter. The cloud control plane also returned nodes an account
could access but could not actually place on (stale heartbeat,
incompatible agent), so the picker and the placement gates
disagreed.

## Decision

1. **Usable-only listing.** The picker offers a node only when
   it is online (fresh heartbeat), not disabled, and below
   capacity (`node-placement.ts`: `isUsableNode`). When no node
   qualifies, no self-hosted option renders at all — the dialog
   offers the cloud only, with no disabled placeholder item.
2. **Server filters first.** The cloud `GET /v1/nodes` returns
   only nodes that are both access-allowed (ADR-0035) and
   usable, including an agent-version compatibility floor (see
   cloud ADR-0036). The dialog's own filter is defence in depth
   for other adapter implementations, on the same fields.
3. **Guided default.** Each offered node shows name, online
   state, load (`running/capacity`) and region when known. The
   account's priority node (cloud access lists) sorts first,
   carries a "priority" marker, and is preselected; a manual
   pick is respected until that node stops being usable.
   Without a priority node the default stays on the cloud.
4. `BrowserNode` grows optional `region` and `priority` fields;
   adapters that cannot supply them simply omit them.

## Consequences

- The picker can no longer offer a placement the server would
  refuse for availability reasons; access refusals remain
  possible only through races (a node filling up mid-dialog),
  which the create call still surfaces as an error.
- Editions without node placement (capability off) are
  unaffected.
