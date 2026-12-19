# 0029 — The control plane is TypeScript, end to end

Status: accepted (2026-12-19).

## Context

The product had exactly one Go component left: the self-hosted node
agent (`cmd/veltab`, `internal/*`, ~15.6k lines). The cloud control
plane was already TypeScript. The same domain logic — engine
catalog, GPU personas, screen derivation, validation, leases,
snapshot policy, extensions, proxy checks, the automation bridge —
was implemented twice, in two languages, and drifted (engine
catalogs and version pins had to be bumped in lockstep across Go,
TS, JSON, and Dockerfiles; the contract existed mostly to police
the drift). The research phase removes all compatibility
constraints, so the cost of a rewrite is at its lifetime minimum.

## Decision

- The self-hosted server is rewritten in TypeScript (Node 24 for
  the runtime; Bun for tooling). The Go agent, the Go camera
  receiver, and the entire `internal/` tree are deleted, along with
  the old CI, deploy assets, and build scripts. Nothing is ported
  through a compatibility shim; there is no transition period.
- Shared domain code lives in npm packages both editions consume
  (ADR-0034): `@veltab/contract`, `@veltab/host`, `@veltab/browser`,
  `@veltab/gateway`, `@veltab/console`, `@veltab/ui`. Edition code
  is adapters and platform modules only.
- The in-image camera receiver and sidecar become part of the one
  image line (ADR-0032), also TypeScript.
- This supersedes veltab-cloud ADR-0004 (node agent in Go); the
  contract between editions is npm packages plus the wire contract,
  not a signed Go REST API.

## Consequences

- One language, one toolchain (Bun), one type surface from the
  wire contract down to the image environment variables.
- Domain rules exist once; conformance cases keep both editions
  honest against the shared contract.
- Go's advantages on the agent (single-binary distribution,
  tiny footprint) are consciously given up; the self-hosted server
  ships as a container image first, with an npm distribution
  (`npx veltab`) as the alternative install path.
