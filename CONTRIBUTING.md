# Contributing to Veltab

Thank you for your interest in contributing to **Veltab**!

## Development Setup

### Prerequisites
- Go 1.25+
- Bun 1.2+ (for the embedded web UI under `apps/web`)
- Docker Engine (for running browser profile containers)

### Quick start

```bash
bun run setup   # install web/UI dependencies
bun run dev     # Go agent on :8080 + Vite on :5173 with hot reload
                # sign in at http://localhost:5173 with the dev password
bun run check   # everything CI runs, locally
                # also: dev:api, dev:web, fmt, test, build:web (see package.json)
```

`bun run dev` stores state in `./.dev-data` (override with `DEV_DATA=`,
`DEV_PASSWORD=`). Rebuild the embedded UI with `bun run build:web` (frozen installs, same as CI) and
commit `internal/webui/dist` if the UI changed.

## Guidelines
- Keep Go packages small and domain-oriented (avoid generic `utils`/`helpers` packages).
- Never publish host ports from browser profile containers; keep the agent bound to loopback (`127.0.0.1:8080`) behind a tunnel.
- Never log secrets (`ADMIN_PASSWORD`, `API_KEY`, `CLOUD_NODE_KEY`, proxy credentials, or VNC passwords).
- Include tests for auth, lease, store, proxy validation, and security-sensitive changes.
- By submitting a pull request, you agree that your contributions will be licensed under the repository's license (AGPL-3.0).

### Hooks and devcontainer

`bun install` at the repo root installs a pre-commit hook
(gofmt, go vet, UI rules on staged files). `.devcontainer/` gives
VS Code / Codespaces a ready Go + Bun + Docker environment; ports
8080 and 5173 are forwarded, then run `bun run dev`.
