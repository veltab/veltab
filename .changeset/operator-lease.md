---
"@veltab/browser": patch
---

Add the operator lease (ADR-0044): lease holders gain a kind,
"human" | "operator", on both lease state shapes. An operator
lease runs 2 minutes against a 20-second heartbeat, never
displaces anyone (no operator force-acquire, against humans or
other operators), and is revoked the moment a human takes
control — unconditionally, surfaced through the acquire result
and the lease manager's new onOperatorPreempted callback.
Human-over-human and no-lease automation semantics are
unchanged; stored states without the field read as "human".
