# Veltab web UI

Vite + React + shadcn/ui (components generated with the shadcn CLI
into src/components/ui, then restyled). Dark-first console.

```bash
bun install
bun run dev    # proxies /api to a local agent on :8080
bun run build  # outputs to ../../internal/webui/dist for go:embed
```

The built assets are committed so the Go binary builds without a
Node toolchain; rebuild and commit after UI changes.
