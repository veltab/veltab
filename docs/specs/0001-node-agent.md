# Spec 0001: Node agent

`veltab serve` runs: REST API, MCP endpoint, takeover/CDP proxy,
embedded UI, watchdog (idle stop, health restart), scheduled backup.
Configuration via environment (see internal/config). State in
DATA_DIR: registry.json, users.json, audit.log, snapshots/, backups/,
cloud-node.json (cloud mode node key, 0600).

## Cloud mode (Veltab Cloud node)

With `CLOUD_REGISTRATION_TOKEN` (one-time `vtr_…`),
`CLOUD_NODE_NAME` and `CLOUD_TUNNEL_HOSTNAME` set, the agent
registers itself with the control plane
(`CLOUD_API_URL`, default `https://veltab.app/api`), persists
the exchanged node key in `DATA_DIR/cloud-node.json`, uses it
as its `API_KEY` (a conflicting explicit `API_KEY` is a startup
error), and heartbeats running/capacity/agent-version every
30 s (`CLOUD_CAPACITY_PROFILES`, default 8; `CLOUD_REGION`
optional). Restarts reuse the persisted key; the token env can
be removed after first registration. `CLOUD_NODE_KEY` provides
a key directly instead.
