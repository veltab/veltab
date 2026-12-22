# The veltab server image: console SPA + Node server. Multi-stage;
# the browser images themselves build from image/browser/.
FROM oven/bun:1 AS web-build
WORKDIR /build
COPY package.json bun.lock ./
COPY packages/contract/package.json packages/contract/package.json
COPY packages/host/package.json packages/host/package.json
COPY packages/browser/package.json packages/browser/package.json
COPY packages/gateway/package.json packages/gateway/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/console/package.json packages/console/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/veltab/package.json apps/veltab/package.json
RUN bun install --frozen-lockfile || bun install
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web
COPY apps/veltab ./apps/veltab
RUN cd packages/ui && bun run typecheck || true
RUN cd apps/web && bunx vite build

FROM oven/bun:1 AS server-build
WORKDIR /build
COPY --from=web-build /build ./
# Bundle everything: the final image's node_modules carries only
# production workspace metadata, so externalized imports (hono,
# @veltab/*) do not resolve at runtime and the published image
# crash-loops on ERR_MODULE_NOT_FOUND. Bun inlines the workspace
# TypeScript sources and all dependencies into dist/main.js.
RUN bun build apps/veltab/src/main.ts \
      --target=node \
      --outdir=dist

FROM node:24-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/veltab/veltab"
WORKDIR /app
ENV NODE_ENV=production
COPY --from=server-build /build/node_modules ./node_modules
COPY --from=server-build /build/dist ./dist
COPY --from=web-build /build/apps/web/dist ./web
ENV VELTAB_WEB_DIST=/app/web
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["node", "dist/main.js"]
