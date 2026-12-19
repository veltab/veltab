# 0031 — Two engines, public names only

Status: accepted (2026-12-19).

## Context

Three engines shipped under upstream project names (camoucat,
clearcote, adryfish), with adryfish as the legacy default and the
name users never chose deliberately. Upstream names leaked into
every public surface: API values, MCP tool descriptions, console
copy in 8 locales, image tags, and docs. Users should not have to
learn three upstream projects to pick a browser; the platform's
own contract is the browser kernel family, not its vendor.

## Decision

- The catalog has two engines with public ids and display names:
  `chromium` and `firefox`. No "internal name + display name"
  split: the id IS the public name, everywhere — API values and
  error messages, MCP tools, console copy and locales, docs,
  the `BROWSER_ENGINE` environment variable, and image tags
  (`ghcr.io/veltab/veltab-browser:{chromium,firefox}-<version>`).
- Upstream project names appear only in image build scripts
  (download URLs, version pins) and ADRs.
- Capability facts are unchanged: chromium keeps CDP, camera, and
  no strict sign-in; firefox keeps strict sign-in, the Playwright
  (Juggler) channel, and has no CDP or camera.
- Engine defaults become per-edition: self-hosted defaults to
  `chromium` (CDP + camera are the self-hosted automation path);
  the cloud platform default is `firefox` (strict sign-in is its
  primary workload). Both defaults are data in
  `@veltab/contract` (`DEFAULT_ENGINE`).
- Everything else in ADR-0027 stands: engine is a creation-time
  choice, fixed for the profile's life; versions are
  platform-managed and roll out through images.
- adryfish is deleted outright: the research phase keeps no
  migration path for existing profiles, and the adryfish image
  variant stops being built once the single image line (ADR-0032)
  lands.

## Consequences

- Supersedes the catalog parts of ADR-0020/0024/0025/0027 and the
  per-engine repositories/ADR naming from ADR-0028 (tags keep the
  `<engine>-<version>` shape, now with public engine ids).
- The cloud's vendored image tree, cloud engine lists, and the
  contract's triple engine definitions collapse into one catalog.
- Console copy says "Chromium"/"Firefox" with the same capability
  labels in all 8 locales.
