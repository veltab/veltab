# 0024 — Third engine substrate: Camoucat browser image + in-image bridge

Status: accepted (2026-12-18). Scope of this ADR: the image and bridge
only. Engine enum, cloud/node wiring and console surface land in their
own changes.

## Context

Camoucat (Firefox-based, daijro/camoucat) passed the stage-1 spike
(three personas ENV-PASS at Google's identifier gate, 13/15 runs) and
the stage-2 bridge bench (11/11 page ops through a Node bridge over
camoucore/Juggler, hot paths at CDP parity). Unlike the Chromium
engines it has no CDP: control goes through a bridge process that owns
one persistent context per profile. Stage-3 line 2 builds that bridge
and image as an OSS shared-layer deliverable; the cloud DO and the Go
agent both consume the same fixed HTTP interface.

## Decision

- `image/browser/Dockerfile` gains `BROWSER_VARIANT=camoucat`, built
  for linux/amd64 and linux/arm64. The browser binary is the official
  Camoucat v159.0-beta.49 release zip per arch, pinned by the GitHub
  release-asset digests (amd64 `ea9c2355…e90`, arm64 `d0ad4789…7c`);
  nothing is vendored. KasmVNC's install becomes arch-aware (official
  arm64 bookworm deb, digest `8e2e7abd…dae`) with amd64 values
  unchanged.
- The bridge (`image/browser/bridge/`, Node, camoucore 0.8.3 +
  playwright-core 1.62.0 exact pins) listens on `0.0.0.0:9333` and is
  the container's control plane for this engine:
  `POST /op {op,args} -> {value}|{error}`, `POST /launch`,
  `POST /close`, `GET /health`, `PUT /blob`. Ops are serialized through
  one mutex; crash recovery is explicit (dead browser → `/op` 502,
  `/health` reports it, next `/launch` relaunches from the same
  profile dir + blob — no silent in-op relaunch).
- Identity is a blob, not a seed: the `generateContextFingerprint`
  dict, stored at `<dataDir>/camou-config.json`, generated once by the
  bridge (timezone/locale from env at generation time) and replayed
  thereafter. Launch always uses `geoip=false`; timezone/locale come
  only from the blob.
- Telemetry is hard-off (`CAMOUCAT_TELEMETRY=0` in entrypoint and in
  the bridge). `FONTCONFIG_FILE` must never be preset in the bridge's
  environment: camoucore passes a caller-provided one through, and the
  stage-2 bench showed that silently zeroes the measurable font
  surface. Entrypoint and bridge both unset it with a log line.
- No gost shim for this engine: Firefox/camoucore do proxy auth
  natively (including SOCKS5); entrypoint passes `PROXY_SERVER`
  verbatim in the `/launch` body.
- The bridge binds 0.0.0.0, so callers on the container network reach
  it directly — no `forward.py`-style relay. Port 9333 follows the
  same never-publish rule as 9222/6901.

## Known gaps (engine capability, not defects)

- No CDP endpoint and no camera passthrough for this engine in this
  stage (entrypoint logs and ignores `CAMERA_PASSTHROUGH=1`).
- Firefox runtime libs (libgtk-3-0, libdbus-glib-1-2, libxt6) are
  added only in the camoucat layer; the shared base stays
  Chromium-shaped.
