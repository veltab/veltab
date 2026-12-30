# Veltab — Product

<!-- impeccable:product-schema 1 -->

**Every tab, a world apart. 多身份，零关联。**

Open-source remote fingerprint browsers: persistent profiles run on
your server, AI agents operate them over MCP/CDP, humans watch
(view-only) or take control with an explicit lease.

This is the self-hosted edition. The hosted cloud (control plane,
billing, fleet) is a separate proprietary product that speaks the
same profile/snapshot contract.

## Platform

web

## Users

Operators who run many browser identities at once (multi-account
operations), and developers whose AI agents drive browsers over
MCP/CDP. Self-hosters run their own nodes.

## Product Purpose

Run many fully isolated browser identities on a server instead of
on one local machine: each profile keeps its fingerprint, proxy
exit, and login state, survives restarts, and can be watched,
controlled, or automated through the same real window.

## Positioning

A profile is not a window in a local app; it is a complete,
isolated identity (fingerprint + proxy exit + persistent storage)
running remotely, addressable by API and MCP as a first-class
surface. Local antidetect browsers cannot copy the remote,
agent-native half of that claim.

## Operating Context

Humans work in the web console; agents connect through the MCP
config or the CDP endpoint. Nodes are self-hosted with Docker; in
cloud mode the node dials out over NodeLink and needs no inbound
ports. Profiles bind to proxies and start fast from snapshots.

## Capabilities and Constraints

- Engines are Chromium and Firefox, Windows persona only; the
  engine is chosen at profile creation and cannot change after.
- Watch and control are separate rights: watch is view-only,
  control is an explicit lease.
- Credentials live in the Secure store （安全凭据）; user-facing
  surfaces never show upstream engine project names, only
  Chromium / Firefox.
- The open-source edition is single-admin.

## Brand Commitments

- Name: Veltab. Logo is used verbatim from the brand source
  files, never redrawn.
- The credential feature is called 安全凭据 / Secure store.

## Evidence on Hand

The marketing site (veltab.app) and the English promo film (v2)
are the public materials on hand. There are no customer
testimonials or case studies; never fabricate any.

## Product Principles

- One profile = one container = one fingerprint identity. Login
  state lives in a volume and survives restarts and upgrades.
- Headful, always: automation and humans share the same real window.
- Watch never disturbs automation; control is an explicit lease.
- No inbound ports required in cloud mode: the node dials out to
  the cloud over the NodeLink WSS channel.
- The open-source edition is the complete product base; the cloud
  only adds commercial services.
- No built-in agent brain: Veltab provides the hands (PageDriver,
  MCP tools, the operator lease); external agents provide the brain.
