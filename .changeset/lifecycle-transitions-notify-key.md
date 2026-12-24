---
"@veltab/browser": patch
"@veltab/gateway": patch
"@veltab/console": patch
---

Report truthful profile lifecycle transitions end to end.
ProfileStatus gains a `state` field carrying the contract's
ProfileState: while a start/stop the BrowserService is
performing is in flight, status reads report "starting" /
"stopping" for exactly the duration of that runtime work (the
transition entry is set and cleared by the operation itself,
including on failure); otherwise the state derives from the
runtime's own report as "running" / "stopped". A restart (stop
then start) therefore polls as running → stopping → stopped →
starting → running instead of reading "running" at every poll
while the container is recreated. The gateway serves the new
state on the profile resource, the metrics endpoint, and the
proxy library's bound-profile list; the console's existing
dot+text status renders the transitional states with a pulse,
so cards and the detail page now show a restart happening.

Also adds the `notifySecretUnreadable` string (all 8 locales)
for the self-hosted notifications page: the notify webhook's
signing secret is now sealed under a data-dir key file
(notify.key, the vault.key pattern) instead of a key derived
from ADMIN_PASSWORD + the API key, so rotating either
credential no longer orphans it. Secrets sealed under the old
derived key migrate transparently on boot; a secret no key can
open is flagged in the settings view and deliveries are
refused — never sent unsigned.
