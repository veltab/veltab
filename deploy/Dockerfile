# cloudflared is bundled so a Veltab Cloud node needs no sidecar:
# the agent supervises it with the tunnel token from registration.
ARG CLOUDFLARED_VERSION=2026.12.0

FROM cloudflare/cloudflared:${CLOUDFLARED_VERSION} AS cloudflared

FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
ARG VERSION=dev
# apps/web source is not needed: built assets live in internal/webui/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /veltab ./cmd/veltab

FROM alpine:3.21
LABEL org.opencontainers.image.source="https://github.com/veltab/veltab"
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /veltab /usr/local/bin/veltab
COPY --from=cloudflared /usr/local/bin/cloudflared /usr/local/bin/cloudflared
RUN cloudflared --version
EXPOSE 8080
ENTRYPOINT ["veltab", "serve"]
