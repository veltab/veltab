---
"@veltab/console": patch
---

Simplify the proxy add/edit dialog: it now takes just a name, the connection fields, and an optional note. Pasting a full proxy link (e.g. socks5://user:pass@host:port) fills the protocol, host, port, username, and password fields automatically, and validation errors render inline. The manual exit-region field and the in-dialog browser binding picker are gone; the exit region is recorded by the connectivity test, and browsers are bound from the browser screens.
