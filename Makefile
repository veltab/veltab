# Developer shortcuts. `make help` lists targets.
.DEFAULT_GOAL := help
DEV_DATA ?= $(CURDIR)/.dev-data
DEV_PASSWORD ?= dev-password-123456

.PHONY: help
help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

.PHONY: setup
setup: ## Install web/UI dependencies
	cd apps/web && bun install --frozen-lockfile
	cd packages/ui && bun install --frozen-lockfile
	cd packages/console && bun install --frozen-lockfile

.PHONY: dev
dev: ## Run Go agent (:8080) and Vite UI (:5173, hot reload) together
	$(MAKE) -j2 dev-api dev-web

.PHONY: dev-api
dev-api: ## Run the Go agent against ./.dev-data
	mkdir -p $(DEV_DATA)
	ADMIN_PASSWORD=$(DEV_PASSWORD) DATA_DIR=$(DEV_DATA) go run ./cmd/veltab

.PHONY: dev-web
dev-web: ## Run the Vite dev server (proxies /api to :8080)
	cd apps/web && bun run dev

.PHONY: fmt
fmt: ## gofmt the Go tree
	gofmt -w ./cmd ./internal

.PHONY: test
test: ## Go tests with the race detector
	go test -race -count=1 ./...

.PHONY: check
check: ## Everything CI runs, locally
	@test -z "$$(gofmt -l ./cmd ./internal)" || (gofmt -l ./cmd ./internal; echo "gofmt needed: make fmt"; exit 1)
	go vet ./...
	go test -race -count=1 ./...
	bun scripts/check-ui.mjs
	bun packages/contract/scripts/check.mjs
	cd packages/console && bun test
	cd apps/web && bun run typecheck

.PHONY: build-web
build-web: ## Rebuild the embedded UI (commit internal/webui/dist)
	cd apps/web && bun run build
