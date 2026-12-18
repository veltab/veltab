# Spec 0001: Node agent

`veltab serve` runs: REST API, MCP endpoint, takeover/CDP proxy,
embedded UI, watchdog (idle stop, health restart), scheduled backup.
Configuration via environment (see internal/config). State in
DATA_DIR: registry.json, users.json, audit.log, snapshots/, backups/,
cloud-node.json (cloud mode node key, 0600).

## Cloud mode (Veltab Cloud node)

Zero-config: with only `CLOUD_REGISTRATION_TOKEN` (one-time
`vtr_…`) set, the agent registers itself with the control plane
(`CLOUD_API_URL`, default `https://veltab.app/api`). The node
name defaults to the host name (`CLOUD_NODE_NAME` overrides).
The registration response returns the node key plus a tunnel
token and assigned hostname (`n-<node-id>.veltab.app`); the agent
persists both in `DATA_DIR/cloud-node.json` (0600), writes the
tunnel token to `DATA_DIR/cloudflared-token` (0600), and
supervises the bundled `cloudflared` (`CLOUDFLARED_PATH`
overrides the binary) with restart backoff. The token is passed
via `--token-file` only — never argv, environment, or logs
(child output is redacted, agent secrets are stripped from the
child environment). Cloud must configure the tunnel ingress to
the agent (`http://127.0.0.1:8080`).

The node key is used as the agent `API_KEY` (a conflicting
explicit `API_KEY` is a startup error) and the agent heartbeats
running/capacity/agent-version every 30 s
(`CLOUD_CAPACITY_PROFILES`, default 8; `CLOUD_REGION` optional).
Restarts reuse the persisted key and tunnel token; the
registration token env can be removed after first registration.
`CLOUD_NODE_KEY` provides a key directly instead, and
`CLOUD_TUNNEL_TOKEN` overrides the tunnel token.

Legacy manual mode: setting `CLOUD_TUNNEL_HOSTNAME` registers
that hostname and the operator runs their own tunnel; the agent
does not start cloudflared unless a tunnel token is also
available.

In cloud mode `ADMIN_PASSWORD` is optional: when unset, a
random password is generated once and persisted in
`DATA_DIR/admin-password` (0600) for session stability; set it
to enable local console login with a chosen password. The
browser image defaults to `ghcr.io/veltab/veltab-browser:adryfish-latest`
and is pulled automatically when missing (`BROWSER_IMAGE`
overrides).
