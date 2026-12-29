---
"@veltab/console": patch
---

The browser detail page's proxy fields now open on SOCKS5 instead of HTTP when no proxy is set, and gain the same paste-a-link field as the proxy library dialog: pasting a full proxy URI (e.g. socks5://user:pass@host:port) fills the protocol and address and applies immediately, with an inline note when the link cannot be parsed. The shared proxy URI parser is also exported as `@veltab/console/proxy-uri` so other console surfaces consume the one implementation instead of growing a second parser.
