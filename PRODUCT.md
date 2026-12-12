# Veltab — Product


**Every tab, a world apart. 一页一世界，彼此零关联。**

Open-source remote fingerprint browsers: persistent profiles run on
your server, AI agents operate them over MCP/CDP, humans watch
(view-only) or take control with an explicit lease.

This is the self-hosted edition. The hosted cloud (control plane,
billing, fleet) is a separate proprietary product that speaks the
same profile/snapshot contract.

## Principles

- One profile = one container = one fingerprint identity. Login
  state lives in a volume and survives restarts and upgrades.
- Headful, always: automation and humans share the same real window.
- Watch never disturbs automation; control is an explicit lease.
- Single binary node agent (Go), no inbound ports required when
  fronted by Cloudflare Tunnel or Tailscale.
