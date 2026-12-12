# Spec 0001: Node agent

`veltab serve` runs: REST API, MCP endpoint, takeover/CDP proxy,
embedded UI, watchdog (idle stop, health restart), scheduled backup.
Configuration via environment (see internal/config). State in
DATA_DIR: registry.json, users.json, audit.log, snapshots/, backups/.
