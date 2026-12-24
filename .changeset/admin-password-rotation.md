---
"@veltab/host": patch
---

Fix ADMIN_PASSWORD rotation silently doing nothing after first
boot in the self-hosted server (apps/veltab, shipped with this
release). The admin credential was seeded into
DATA_DIR/users.json on first initialization and the stored hash
won forever after: changing ADMIN_PASSWORD in .env and
recreating the container left the old password working and the
new one rejected, while the operator believed the rotation had
taken effect. LocalAuth now treats the environment as the source
of truth on every boot — when ADMIN_PASSWORD is set and does not
verify against the stored admin credential, the stored hash is
replaced and one line is logged ("admin password updated from
ADMIN_PASSWORD"). An unset ADMIN_PASSWORD leaves the stored
credential untouched. Tradeoff, now documented in
deploy/docker-compose.yml: the env value wins over a password
changed through the console on the next restart.
