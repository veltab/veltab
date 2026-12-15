# ADR-0005: Zero-config Cloud tunnel

Status: accepted, 2026-12-13.

## Decision

A self-hosted node joins Veltab Cloud with a single setting,
`CLOUD_REGISTRATION_TOKEN`. The control plane allocates the
tunnel: the registration response returns `tunnelToken` and
`tunnelHostname` (`n-<node-id>.veltab.app`, a first-level subdomain covered by the zone's Universal SSL, ingress configured by
Cloud to `http://127.0.0.1:8080`). The agent persists the token
in the data directory (0600), writes it to a 0600 token file,
and supervises a `cloudflared` binary bundled in the agent
image (pinned version, `--token-file`, restart backoff, output
redaction, secrets stripped from the child environment).

Corollaries:

- Node name defaults to the host name; `ADMIN_PASSWORD` is
  optional in cloud mode (generated once, persisted 0600).
- The browser image defaults to the published GHCR image and
  is pulled automatically when missing.
- Legacy manual mode is preserved: `CLOUD_TUNNEL_HOSTNAME`
  registers an operator-run tunnel hostname and the agent does
  not start cloudflared without a tunnel token.

## Alternatives considered

- Sidecar cloudflared container in compose: more moving parts
  for the operator, token must be handed between containers,
  and a plain `docker run` cannot express it.
- Agent downloads cloudflared at runtime: supply-chain and
  offline-install risk; bundling in the image is verifiable at
  build time.
