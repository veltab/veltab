# The one browser image line (ADR-0032): one container = one
# profile. Headful fingerprint browser on KasmVNC (its own X
# server); CDP for automation (chromium), the in-image Node bridge
# for automation (firefox), the KasmVNC web client for human
# takeover, and the Node profile-data sidecar for /data in/out.
#
# Build targets (public engine names only, ADR-0031):
#   docker build --target chromium -f image/browser/Dockerfile .
#   docker build --target firefox  -f image/browser/Dockerfile .
# Upstream project names appear only in the pinned download URLs
# below. Image tags carry the engine name:
#   ghcr.io/veltab/veltab-browser:{chromium,firefox}-<version>

# Base images are digest-pinned (multi-arch manifest lists) so every
# rebuild starts from the exact same userland; bump deliberately.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS kasm-client
WORKDIR /build
COPY kasm-client/ ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --legacy-peer-deps --no-audit --no-fund
RUN npm run build && node verify.mjs --dist

# Profile-data sidecar dependencies: ws (camera ingest server) and
# jpeg-js (frame decode). Installed once, copied into every
# variant.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS sidecar-deps
WORKDIR /opt/sidecar
COPY image/browser/sidecar-package.json ./package.json
COPY image/browser/sidecar-package-lock.json ./package-lock.json
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund

# Shared runtime base for both browser variants. All common layers
# live here so chromium and firefox images share them when built in
# the same build (shared layer blobs in the registry).
FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS common
LABEL org.opencontainers.image.source="https://github.com/veltab/veltab"

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl unzip xz-utils gosu python3-minimal \
      openbox scrot \
      libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 \
      libpango1.0-0 libcairo2 libxshmfence1 libx11-xcb1 libxcb-dri3-0 \
    # No Debian font packages: the persona font library copied from
    # the engine archive (below) ships the real families a browser
    # can measure — including Liberation, Noto Sans CJK and Noto
    # Color Emoji — so the distro copies (fonts-noto-cjk alone is
    # ~93MB) were pure duplication in the font pool.
    # scrot is the only imlib2 consumer (sidecar preview captures,
    # ADR-0046) and it only ever writes JPEG/PNG; the HEIF, JPEG XL
    # and PostScript loaders drag in libheif's codec stack and
    # ghostscript (~80MB) that nothing in the image ever loads.
    # They are hard package dependencies of libimlib2, so they are
    # removed as files in the same layer that installs them.
    && rm -f /usr/lib/x86_64-linux-gnu/imlib2/loaders/heif.so \
             /usr/lib/x86_64-linux-gnu/imlib2/loaders/jxl.so \
             /usr/lib/x86_64-linux-gnu/imlib2/loaders/ps.so \
             /usr/lib/x86_64-linux-gnu/libheif.so.1* \
             /usr/lib/x86_64-linux-gnu/libaom.so.3* \
             /usr/lib/x86_64-linux-gnu/libx265.so.199* \
             /usr/lib/x86_64-linux-gnu/libdav1d.so.6* \
             /usr/lib/x86_64-linux-gnu/libde265.so.0* \
             /usr/lib/x86_64-linux-gnu/libjxl.so.0.7* \
             /usr/lib/x86_64-linux-gnu/libjxl_threads.so.0.7* \
             /usr/lib/x86_64-linux-gnu/libgs.so.10* \
             /usr/lib/x86_64-linux-gnu/libspectre.so.1* \
    && rm -rf /usr/share/poppler /usr/share/ghostscript

# KasmVNC server: replaces Xvfb + x11vnc + websockify/noVNC. It is
# its own X server (Xkasmvnc) and serves its web client + WebSocket
# on one port (6901). Pinned to the official bookworm .deb from the
# KasmVNC GitHub releases; parameters are configured per quality
# tier in entrypoint.sh via ~/.vnc/kasmvnc.yaml (see ADR-0007).
# 1.5.x release assets are named kasmvncserver_debian_bookworm_*
# (the debian_ infix is new; the 1.4.0 assets had no infix). Server
# 1.5.2 pairs with the vendored client at upstream master — the
# protocol send-gates the fork carried against 1.4.0 are gone
# (ADR-0054).
ARG KASMVNC_VERSION=1.5.2
ARG KASMVNC_SHA256=5f4bfda43e89178782eac37ae463b1d95d16ac5e45da8b7989ec75404e764993
ARG KASMVNC_SHA256_ARM64=b847429cbcf95736fdd5c3be682eea38cae4d689f012eec9c2d5f221b175d1c2
# Buildx automatic platform arg; empty on the legacy builder, which
# still produces amd64 and keeps the historical filename/digest.
ARG TARGETARCH
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) kasmvnc_arch=amd64; kasmvnc_sha="${KASMVNC_SHA256}" ;; \
      arm64) kasmvnc_arch=arm64; kasmvnc_sha="${KASMVNC_SHA256_ARM64}" ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH} (expected amd64 or arm64)" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/kasmvnc.deb \
      "https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VERSION}/kasmvncserver_debian_bookworm_${KASMVNC_VERSION}_${kasmvnc_arch}.deb"; \
    echo "${kasmvnc_sha}  /tmp/kasmvnc.deb" | sha256sum -c -; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/kasmvnc.deb; \
    rm /tmp/kasmvnc.deb; \
    make-ssl-cert generate-default-snakeoil --force-overwrite; \
    # kasmvncserver's libgl1 dependency chain installs Mesa's DRI
    # drivers with llvmpipe's LLVM (~165MB). Nothing in the image
    # ever opens a DRI device: the browsers render through their
    # bundled software GL and Xkasmvnc only needs libglvnd's
    # dispatch libraries, which stay. Removed as files in the
    # install layer; the X server, openbox and the websocket
    # listener all start without them (verified by boot test).
    rm -f /usr/lib/x86_64-linux-gnu/libLLVM-15.so.1* \
          /usr/lib/x86_64-linux-gnu/libz3.so.4* \
          /usr/lib/x86_64-linux-gnu/dri/*.so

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

# Profile user (before any engine work that runs as chrome, e.g.
# the fpgen model bake below).
RUN useradd -m -u 1000 chrome && usermod -a -G ssl-cert chrome && mkdir -p /data && chown chrome:chrome /data

# Node 24 LTS runtime: the profile-data sidecar (every variant) and
# the firefox automation bridge (firefox variant). The final stage
# is debian-slim without Node; checksum-of-checksums against
# nodejs.org SHASUMS256.txt, no hand-invented digest.
ARG NODE_VERSION=24.11.1
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) node_arch=x64 ;; \
      arm64) node_arch=arm64 ;; \
      *) echo "unsupported TARGETARCH for Node: ${TARGETARCH} (expected amd64 or arm64)" >&2; exit 1 ;; \
    esac; \
    node_tarball="node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    curl -fsSL -o "/tmp/${node_tarball}" \
      "https://nodejs.org/dist/v${NODE_VERSION}/${node_tarball}"; \
    curl -fsSL -o /tmp/SHASUMS256.txt \
      "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    awk -v f="${node_tarball}" '$2 == f' /tmp/SHASUMS256.txt > /tmp/node.sha256; \
    test -s /tmp/node.sha256; \
    (cd /tmp && sha256sum -c /tmp/node.sha256); \
    mkdir -p /opt/node; \
    tar -xJf "/tmp/${node_tarball}" -C /opt/node --strip-components=1; \
    rm -f "/tmp/${node_tarball}" /tmp/SHASUMS256.txt /tmp/node.sha256; \
    # The C++ headers (~67MB) are build-time only: nothing in the
    # image compiles a native module, at build time or runtime
    # (every npm dependency shipped is pure JS). npm itself stays —
    # the firefox stage installs the bridge with it.
    rm -rf /opt/node/include; \
    ln -sf /opt/node/bin/node /usr/local/bin/node; \
    ln -sf /opt/node/bin/npm /usr/local/bin/npm; \
    ln -sf /opt/node/bin/npx /usr/local/bin/npx

# Sidecar: profile-data plane + CDP relay + camera ingest, one
# process, shared guest contract (packages/contract guest.ts).
COPY --from=sidecar-deps /opt/sidecar/node_modules /opt/sidecar/node_modules
COPY image/browser/sidecar.mjs /opt/sidecar/sidecar.mjs

# KasmVNC validates the (default) snakeoil TLS paths even with
# require_ssl off, and the key is group-readable only: chrome
# must be in ssl-cert to start the server (already a member).
COPY image/browser/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
# Persona shim extension: restores the standard PDF plugin set on
# hosts where the internal PDF viewer never registers. Always
# loaded by the entrypoint; inert when the native plugin list is
# non-empty. See persona-shim/shim.js and docs/adr/0015.
COPY image/browser/persona-shim /opt/persona-shim

# 9222 = CDP relay (automation), 9333 = firefox bridge HTTP API,
# 6901 = KasmVNC web/WebSocket (human takeover), 6902 = camera
# ingest WebSocket (only when cameraPassthrough is on), 9777 =
# profile-data sidecar. Never publish these on a public interface;
# compose binds them to 127.0.0.1 only.
EXPOSE 9222 6901 6902 9333 9777
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD if [ "$BROWSER_ENGINE" = "firefox" ]; then curl -fs http://127.0.0.1:9333/health >/dev/null; else curl -fs http://127.0.0.1:9222/json/version >/dev/null; fi && curl -s http://127.0.0.1:6901/ >/dev/null && curl -fs http://127.0.0.1:9777/health >/dev/null || exit 1
VOLUME ["/data"]
ENTRYPOINT ["/entrypoint.sh"]

# Firefox engine staging stage. Only the final stage's layers are
# pushed; the large intermediate engine layer stays in the local
# BuildKit cache and is never uploaded. The split script moves the
# 2.1GB font tree into top-level staging dirs so the firefox target
# can copy each shard as its own small layer (the Cloudflare managed
# registry times out committing a single ~2.6GB engine blob).
FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS camoucat-engine
ARG TARGETARCH

ARG CAMOUCAT_VERSION=159.0-beta.49
ARG CAMOUCAT_SHA256_AMD64=ea9c23558b425ef4cd23f46c26f54edd39740366bb54080bdd27d01492725e90
ARG CAMOUCAT_SHA256_ARM64=d0ad4789ec19a7ad7d73d213eca96148112340c33698363049f6999492aaed7c

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl unzip python3-minimal

RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) camoucat_asset="camoucat-${CAMOUCAT_VERSION}-lin.x86_64.zip"; camoucat_sha="${CAMOUCAT_SHA256_AMD64}" ;; \
      arm64) camoucat_asset="camoucat-${CAMOUCAT_VERSION}-lin.arm64.zip"; camoucat_sha="${CAMOUCAT_SHA256_ARM64}" ;; \
      *) echo "unsupported TARGETARCH for firefox: ${TARGETARCH} (expected amd64 or arm64)" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/camoucat.zip \
      "https://github.com/daijro/camoucat/releases/download/v${CAMOUCAT_VERSION}/${camoucat_asset}"; \
    echo "${camoucat_sha}  /tmp/camoucat.zip" | sha256sum -c -; \
    mkdir -p /opt/camoucat; \
    unzip -q /tmp/camoucat.zip -d /opt/camoucat; \
    rm /tmp/camoucat.zip; \
    if [ ! -f /opt/camoucat/camoucat ]; then \
      set -- /opt/camoucat/*; \
      if [ "$#" -eq 1 ] && [ -d "$1" ]; then \
        cp -a "$1"/. /opt/camoucat/; \
        rm -rf "$1"; \
      fi; \
    fi; \
    chmod +x /opt/camoucat/camoucat

COPY image/browser/split-fonts.py /tmp/split-fonts.py
RUN python3 /tmp/split-fonts.py && \
    find /opt/camoucat /opt/camoucat-stage-* \
      -exec touch -h -d '2026-01-01T00:00:00Z' {} +

# Firefox target (upstream: the camoucat identity browser) with its
# own launcher binary (/opt/camoucat/camoucat); no chrome symlink.
# Digests come from GitHub's release-asset metadata (amd64 + arm64).
FROM common AS firefox
ENV BROWSER_ENGINE=firefox

# Firefox runtime libraries (Debian bookworm names are
# arch-independent). Kept before the engine layers so a camoucat
# version bump does not invalidate this apt layer.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      libgtk-3-0 libdbus-glib-1-2 libxt6

# Each COPY is a separate final-image layer: core (~445MB) plus
# the Windows font groups (ADR-0048: the fingerprint platform is
# fixed to Windows, so the macOS/Linux-only groups — M, L, LM —
# are not shipped; W, LW, MW and the shared LMW shards are).
# Order matters: core carries everything except the moved group
# dirs.
COPY --from=camoucat-engine /opt/camoucat              /opt/camoucat
COPY --from=camoucat-engine /opt/camoucat-stage-w      /opt/camoucat/fonts
COPY --from=camoucat-engine /opt/camoucat-stage-lw     /opt/camoucat/fonts
COPY --from=camoucat-engine /opt/camoucat-stage-mw     /opt/camoucat/fonts
COPY --from=camoucat-engine /opt/camoucat-stage-lmw0   /opt/camoucat/fonts
COPY --from=camoucat-engine /opt/camoucat-stage-lmw1   /opt/camoucat/fonts

# Firefox bridge: playwright-core drives the engine, together with
# the fpgen model bake: without it every start on a fresh HOME
# downloads ~200MB at launch or fails when the model was never
# installed (the bridge also ensures it lazily).
COPY image/browser/bridge/ /opt/bridge/
RUN --mount=type=cache,target=/root/.npm \
    set -eu; \
    cd /opt/bridge && npm ci --omit=dev --no-audit --no-fund && \
    gosu chrome env HOME=/home/chrome node --input-type=module -e \
      'await import("camoucore/camoucat"); const { ensureModel } = await import("fpgen-js"); await ensureModel();'

# Chromium target (upstream: the clearcote fingerprint fork, whose
# release key is verified at pin time — see ADR-0020 in docs/adr).
# Defined last so a bare `docker build` keeps the historical
# chromium default; release builds pass --target explicitly.
FROM common AS chromium
ARG CLEARCOTE_VERSION=0.1.0-pre.26
ARG CLEARCOTE_CHROMIUM=151.0.7922.108
ARG CLEARCOTE_SHA256=6c06f95783410d09799828b93f7bb26ac8174354b87f580827c8bcf1f2226b7e
ENV BROWSER_ENGINE=chromium
RUN set -eu; \
    mkdir -p /opt/chromium; \
    curl -fsSL -o /tmp/clearcote.tar.xz \
      "https://github.com/clearcotelabs/clearcote-browser/releases/download/v${CLEARCOTE_VERSION}/clearcote-${CLEARCOTE_CHROMIUM}-linux-x64.tar.xz" \
    && echo "${CLEARCOTE_SHA256}  /tmp/clearcote.tar.xz" | sha256sum -c - \
    && tar -xJf /tmp/clearcote.tar.xz -C /opt/chromium --strip-components=1 \
    && rm /tmp/clearcote.tar.xz \
    && ln -s /opt/chromium/chrome /usr/local/bin/chrome

# Persona core fonts: the real Windows font files from the same
# pinned engine archive the firefox target ships (its font tree is
# the project's per-persona font library), installed into the
# system font pool. The base image's metric-compatible font set is
# far smaller than any real machine's, so font measurement gave
# the container away; with the real files installed, the persona
# measures the Windows core fonts (the selfcheck enforces the
# floor). Only the Windows groups ship — W, LW, MW and the shared
# LMW shards; the fingerprint platform is fixed to Windows
# (ADR-0048), so the macOS/Linux-only groups stay out of the
# image. One shard per layer, mirroring the firefox target's
# layering. No FONTCONFIG_FILE is set anywhere: font configuration
# stays the engine's own (the entrypoint and the firefox bridge
# both refuse an inherited one).
COPY --from=camoucat-engine /opt/camoucat-stage-w      /usr/share/fonts/persona
COPY --from=camoucat-engine /opt/camoucat-stage-lw     /usr/share/fonts/persona
COPY --from=camoucat-engine /opt/camoucat-stage-mw     /usr/share/fonts/persona
COPY --from=camoucat-engine /opt/camoucat-stage-lmw0   /usr/share/fonts/persona
COPY --from=camoucat-engine /opt/camoucat-stage-lmw1   /usr/share/fonts/persona
RUN fc-cache -f >/dev/null 2>&1 || true
