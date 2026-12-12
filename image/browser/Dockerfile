# Remote fingerprint browser: one container = one profile.
# Headful fingerprint-chromium on Xvfb; CDP for automation, noVNC for human takeover.
FROM debian:bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/ExporAI/veltab"

ARG FP_VERSION=150.0.7871.186
ARG FP_SHA256=48eff860053efd9ad498d51370f0a1f59f983df39c02a72ad2a8682cdead4055

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils gosu python3-minimal \
      xvfb openbox x11vnc \
      fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-cjk fonts-noto-color-emoji \
      libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 \
      libpango-1.0-0 libcairo2 libxshmfence1 libx11-xcb1 libxcb-dri3-0 \
    && rm -rf /var/lib/apt/lists/*

# noVNC + websockify from pinned tarballs (the Debian novnc/websockify
# packages pull a large python dependency tree whose postinst scripts
# break under amd64 emulation on Apple Silicon).
ARG NOVNC_VERSION=1.5.0
ARG NOVNC_SHA256=6a73e41f98388a5348b7902f54b02d177cb73b7e5eb0a7a0dcf688cc2c79b42a
ARG WEBSOCKIFY_VERSION=0.12.0
ARG WEBSOCKIFY_SHA256=37448ec992ef626f29558404cf6535592d02894ec1d5f0990a8c62621b39a967
RUN curl -fsSL -o /tmp/novnc.tar.gz \
      "https://github.com/novnc/noVNC/archive/refs/tags/v${NOVNC_VERSION}.tar.gz" \
    && echo "${NOVNC_SHA256}  /tmp/novnc.tar.gz" | sha256sum -c - \
    && mkdir -p /usr/share/novnc \
    && tar -xzf /tmp/novnc.tar.gz -C /usr/share/novnc --strip-components=1 \
    && curl -fsSL -o /tmp/websockify.tar.gz \
      "https://github.com/novnc/websockify/archive/refs/tags/v${WEBSOCKIFY_VERSION}.tar.gz" \
    && echo "${WEBSOCKIFY_SHA256}  /tmp/websockify.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/websockify \
    && tar -xzf /tmp/websockify.tar.gz -C /opt/websockify --strip-components=1 \
    && rm /tmp/novnc.tar.gz /tmp/websockify.tar.gz

# gost: local unauthenticated HTTP proxy forwarding to the profile's
# upstream proxy (Chromium cannot do proxy auth itself).
ARG GOST_VERSION=3.3.3
ARG GOST_SHA256=f4c1255dc892a7014c0ad6e5f1c3573108f7bea4403f04f21873406ab58aa666
RUN curl -fsSL -o /tmp/gost.tar.gz \
      "https://github.com/go-gost/gost/releases/download/v${GOST_VERSION}/gost_${GOST_VERSION}_linux_amd64.tar.gz" \
    && echo "${GOST_SHA256}  /tmp/gost.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/gost.tar.gz -C /usr/local/bin gost \
    && rm /tmp/gost.tar.gz

# fingerprint-chromium (ungoogled-chromium fork, --fingerprint=<seed> engine-level spoofing)
RUN curl -fsSL -o /tmp/fp.tar.xz \
      "https://github.com/adryfish/fingerprint-chromium/releases/download/${FP_VERSION}/ungoogled-chromium-${FP_VERSION}-1-x86_64_linux.tar.xz" \
    && echo "${FP_SHA256}  /tmp/fp.tar.xz" | sha256sum -c - \
    && mkdir -p /opt/chromium \
    && tar -xJf /tmp/fp.tar.xz -C /opt/chromium --strip-components=1 \
    && rm /tmp/fp.tar.xz \
    && ln -s /opt/chromium/chrome /usr/local/bin/chrome

RUN useradd -m -u 1000 chrome && mkdir -p /data && chown chrome:chrome /data

COPY entrypoint.sh forward.py /
RUN chmod +x /entrypoint.sh

# 9222 = CDP (automation), 6080 = noVNC (human takeover). Never publish these
# on a public interface; compose binds them to 127.0.0.1 only.
EXPOSE 9222 6080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fs http://127.0.0.1:9223/json/version >/dev/null && curl -fs http://127.0.0.1:6080/vnc.html >/dev/null || exit 1
VOLUME ["/data"]
ENTRYPOINT ["/entrypoint.sh"]
