# ADR-0003: Repo moves to the veltab GitHub organization

Status: accepted (2026-12-12)

## Decision

This repository transfers from `ExporAI/veltab` to
`veltab/veltab`; the cloud repo likewise becomes
`veltab/veltab-cloud`. Go module path is
`github.com/veltab/veltab`; images publish to
`ghcr.io/veltab/veltab` and `ghcr.io/veltab/veltab-browser`.
Supersedes the repository locations in ADR-0002; the open-core
split is unchanged.
