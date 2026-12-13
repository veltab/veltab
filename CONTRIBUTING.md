# Contributing to Veltab

Thank you for your interest in contributing to **Veltab**!

## Development Setup

### Prerequisites
- Go 1.25+
- Bun 1.2+ (for the embedded web UI under `apps/web`)
- Docker Engine (for running browser profile containers)

### Running Checks Locally

```bash
# Go formatting, vet, and race-detector tests
gofmt -w ./cmd ./internal
go vet ./...
go test -race -count=1 ./...

# Rebuild embedded Web UI (commit updated internal/webui/dist if UI changed)
cd apps/web
bun install --frozen-lockfile
bun run build
```

## Guidelines
- Keep Go packages small and domain-oriented (avoid generic `utils`/`helpers` packages).
- Never publish host ports from browser profile containers; keep the agent bound to loopback (`127.0.0.1:8080`) behind a tunnel.
- Never log secrets (`ADMIN_PASSWORD`, `API_KEY`, `CLOUD_NODE_KEY`, proxy credentials, or VNC passwords).
- Include tests for auth, lease, store, proxy validation, and security-sensitive changes.
- By submitting a pull request, you agree that your contributions will be licensed under the repository's license (AGPL-3.0).
