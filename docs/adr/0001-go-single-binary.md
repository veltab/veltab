# ADR-0001: Go single-binary node agent

Status: accepted, 2026-12-11. Supersedes the Node.js demo gateway.

The self-hosted edition is one Go binary (`veltab serve`) plus the
browser image. Rationale: trivial distribution for self-hosters and
BYO nodes, mature Docker client ecosystem, small resident footprint,
cross-compilation. The web UI is embedded with go:embed.
