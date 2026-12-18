# 0024 — Third engine (Camoucat): bridge transport in the Go agent

Status: accepted (2026-12-18). Agent side of stage-3 Camoucat
integration; the browser image/entrypoint and the cloud control plane
land in their own changes.

## Context

Camoucat is a Firefox-based fingerprint browser driven through
Juggler/Playwright, not CDP. A Node bridge process inside the browser
container hosts the browser and exposes the page-op surface the cloud
control plane already uses (stage-2 bench: 11/11 ops verified against
the CDP baseline). The agent therefore needs a second transport next
to internal/cdp, selected per profile by its pinned engine.

## Decision

- New package `internal/bridge`: HTTP client for the bridge at the
  container IP the agent already resolves for CDP, port 9333.
  Endpoints: `POST /op {op,args} -> {value}|{error}`, `POST /launch`,
  `POST /close`, `GET /health`, `PUT /blob?name=`. No retries: a
  failed op is reported once, with the bridge's error text verbatim.
- Routing is by `profile.engine == "camoucat"` at the existing call
  sites only: MCP page tools (pre-dispatch in mcpCall), the REST/MCP
  screenshot, and the fingerprint selfcheck. Human-lease checks and
  AutomationSeen run before the transport is chosen, identically on
  both transports. The CDP paths are behaviourally unchanged.
- Engine plumbing mirrors the existing engines: `BROWSER_IMAGE_CAMOUCAT`
  config, profile validation, per-engine container image selection,
  and `CLOUD_SUPPORTED_ENGINES` / default supportedEngines gain
  `camoucat` (nodes advertise the subset they actually run; Mac arm64
  nodes use the upstream lin.arm64 image).
- Lifecycle: profile readiness for camoucat probes bridge `/health`
  instead of the CDP `/json/version`; profile Stop calls bridge
  `/close` first (best effort, logged; container stop is the backstop).
- Upload: files are still staged to `/data/uploads/<name>` in the
  container; the bridge op receives `filename`, `path`
  (`/data/uploads/<name>`) and `size`, and the bridge process reads
  the file itself (setInputFiles semantics) instead of
  DOM.setFileInputFiles.

## Selfcheck expectations for a Firefox engine

buildSelfChecks branches per item for camoucat (the Chromium criteria
are untouched): timezone/language/webdriver/cores/audio/exit items are
shared; platform matches Firefox platform strings; WebGL must be
non-empty and consistent with the persona (llvmpipe is the honest
host form only for a linux persona) plus a vendor/renderer pair
check; screen is persona-configured, not seed-derived (sanity range
only); plugins are not a signal on Firefox (warn); canvas readback
follows Camoucat's designed form — self-consistent for a host-OS
persona, per-read randomized (RFP-style) for cross-OS personas, so
hash equality is not required; a new hard `fonts` assertion requires
the persona's measurable core fonts (windows subset all 12, macOS
≥13 of 15, linux baseline all 10, probed against the 34-font bench
list) so a silent FONTCONFIG_FILE override in the bridge environment
fails loudly; a new `ua-platform` check requires a Firefox UA
consistent with the persona platform, and treats the absence of
UA-CH (`navigator.userAgentData`) as the normal Firefox state.

## Consequences

- Camoucat profiles have no CDP endpoint; `veltab_cdp_url` and the
  CDP gateway are Chromium-only surfaces (documented product gap,
  same class as camera passthrough on this engine).
- The bridge is a new in-container failure surface: bridge errors
  surface to callers as-is instead of being retried into false
  success.
