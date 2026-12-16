# Remote fingerprint browser: one container = one profile.
# Headful fingerprint-chromium on KasmVNC (its own X server);
# CDP for automation, the KasmVNC web client for human takeover.

# KasmVNC web client: we ship our fork (kasm-client/ in this repo,
# MPL-2.0 — see kasm-client/UPSTREAM.md) instead of the client's
# stock build: Veltab branding/theme, trimmed panels, console
# locale wiring. Built with the pinned Node/npm below; the
# upstream devDeps need --legacy-peer-deps.
FROM node:24-bookworm-slim AS kasm-client
WORKDIR /build
COPY kasm-client/ ./
RUN npm ci --legacy-peer-deps --no-audit --no-fund
RUN npm run build && node verify.mjs --dist

# veltab-camera: the camera-passthrough receiver (JPEG WebSocket
# ingestion -> Y4M slot writer). Same Go implementation ships in
# every browser image, so Cloud containers and self-hosted nodes
# behave identically (docs/adr/0013).
FROM golang:1.25-alpine AS camera-build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/veltab-camera ./cmd/veltab-camera
COPY internal/camera ./internal/camera
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /veltab-camera ./cmd/veltab-camera

FROM debian:bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/veltab/veltab"

# Browser fingerprint engine variant: adryfish (fingerprint-chromium)
# or clearcote (Clearcote open edition). Container env BROWSER_ENGINE
# defaults to the variant built here for manual runs; the agent
# passes BROWSER_ENGINE per profile. See docs/adr/0020.
ARG BROWSER_VARIANT=adryfish
ENV BROWSER_ENGINE=${BROWSER_VARIANT}

ARG FP_VERSION=150.0.7871.186
ARG FP_SHA256=48eff860053efd9ad498d51370f0a1f59f983df39c02a72ad2a8682cdead4055
ARG CLEARCOTE_VERSION=0.1.0-pre.26
ARG CLEARCOTE_CHROMIUM=151.0.7922.108
ARG CLEARCOTE_SHA256=6c06f95783410d09799828b93f7bb26ac8174354b87f580827c8bcf1f2226b7e

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils gosu python3-minimal \
      openbox \
      fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-cjk fonts-noto-color-emoji \
      libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 \
      libpango-1.0-0 libcairo2 libxshmfence1 libx11-xcb1 libxcb-dri3-0 \
    && rm -rf /var/lib/apt/lists/*

# KasmVNC server: replaces Xvfb + x11vnc + websockify/noVNC. It is
# its own X server (Xkasmvnc) and serves its web client + WebSocket
# on one port (6901, loopback only inside the container). Pinned to
# the official bookworm .deb from the KasmVNC GitHub releases;
# parameters are configured per quality tier in entrypoint.sh via
# ~/.vnc/kasmvnc.yaml (see docs/adr/0007-kasmvnc-player.md).
ARG KASMVNC_VERSION=1.4.0
ARG KASMVNC_SHA256=a059b9db8d93a7d8bb753e9cf2b119b132c8cf0d832b549a1287b81be68e956a
RUN curl -fsSL -o /tmp/kasmvnc.deb \
      "https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VERSION}/kasmvncserver_bookworm_${KASMVNC_VERSION}_amd64.deb" \
    && echo "${KASMVNC_SHA256}  /tmp/kasmvnc.deb" | sha256sum -c - \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/kasmvnc.deb \
    && rm /tmp/kasmvnc.deb \
    && rm -rf /var/lib/apt/lists/* \
    && make-ssl-cert generate-default-snakeoil --force-overwrite

# Replace the .deb's stock web client with our fork's build.
RUN rm -rf /usr/share/kasmvnc/www
COPY --from=kasm-client /build/dist /usr/share/kasmvnc/www

# gost: local unauthenticated HTTP proxy forwarding to the profile's
# upstream proxy (Chromium cannot do proxy auth itself).
ARG GOST_VERSION=3.3.3
ARG GOST_SHA256=f4c1255dc892a7014c0ad6e5f1c3573108f7bea4403f04f21873406ab58aa666
RUN curl -fsSL -o /tmp/gost.tar.gz \
      "https://github.com/go-gost/gost/releases/download/v${GOST_VERSION}/gost_${GOST_VERSION}_linux_amd64.tar.gz" \
    && echo "${GOST_SHA256}  /tmp/gost.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/gost.tar.gz -C /usr/local/bin gost \
    && rm /tmp/gost.tar.gz

# Clearcote pin verified at pin time by SHA-256 against the official
# .sha256/SHA256SUMS and GPG signature with the Clearcote release key
# (fingerprint CA96 F185 … B7A8 6B0F) — see docs/adr/0020; the build
# itself checks SHA-256 like every other pinned artifact in this file.
# Browser binary: adryfish fingerprint-chromium (ungoogled-chromium
# fork, --fingerprint=<seed> engine-level spoofing) or Clearcote open
# edition, selected by BROWSER_VARIANT.
RUN set -eu; \
    mkdir -p /opt/chromium; \
    case "${BROWSER_VARIANT}" in \
      adryfish) \
        curl -fsSL -o /tmp/fp.tar.xz \
          "https://github.com/adryfish/fingerprint-chromium/releases/download/${FP_VERSION}/ungoogled-chromium-${FP_VERSION}-1-x86_64_linux.tar.xz" \
        && echo "${FP_SHA256}  /tmp/fp.tar.xz" | sha256sum -c - \
        && tar -xJf /tmp/fp.tar.xz -C /opt/chromium --strip-components=1 \
        && rm /tmp/fp.tar.xz ;; \
      clearcote) \
        curl -fsSL -o /tmp/clearcote.tar.xz \
          "https://github.com/clearcotelabs/clearcote-browser/releases/download/v${CLEARCOTE_VERSION}/clearcote-${CLEARCOTE_CHROMIUM}-linux-x64.tar.xz" \
        && echo "${CLEARCOTE_SHA256}  /tmp/clearcote.tar.xz" | sha256sum -c - \
        && tar -xJf /tmp/clearcote.tar.xz -C /opt/chromium --strip-components=1 \
        && rm /tmp/clearcote.tar.xz ;; \
      *) \
        echo "unknown BROWSER_VARIANT: ${BROWSER_VARIANT} (expected adryfish or clearcote)" >&2; \
        exit 1 ;; \
    esac; \
    ln -s /opt/chromium/chrome /usr/local/bin/chrome

# KasmVNC validates the (default) snakeoil TLS paths even with
# require_ssl off, and the key is group-readable only: chrome
# must be in ssl-cert to start the server.
RUN useradd -m -u 1000 chrome && usermod -a -G ssl-cert chrome && mkdir -p /data && chown chrome:chrome /data

COPY image/browser/entrypoint.sh image/browser/forward.py /
RUN chmod +x /entrypoint.sh
# Persona shim extension: restores the standard PDF plugin set on
# hosts where the internal PDF viewer never registers (Rosetta).
# Always loaded by the entrypoint; inert when the native plugin
# list is non-empty. See persona-shim/shim.js and docs/adr/0015.
COPY image/browser/persona-shim /opt/persona-shim
COPY --from=camera-build /veltab-camera /usr/local/bin/veltab-camera

# 9222 = CDP (automation), 6901 = KasmVNC web/WebSocket (human
# takeover), 6902 = camera ingestion WebSocket (only listening
# when the profile enables cameraPassthrough). Never publish
# these on a public interface; compose binds them to 127.0.0.1
# only. The KasmVNC probe expects 401 (Basic Auth) or 200, so no
# -f there: connection success is enough.
EXPOSE 9222 6901 6902
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fs http://127.0.0.1:9222/json/version >/dev/null && curl -s http://127.0.0.1:6901/ >/dev/null || exit 1
VOLUME ["/data"]
ENTRYPOINT ["/entrypoint.sh"]
