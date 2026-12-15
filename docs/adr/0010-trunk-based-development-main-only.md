# ADR-0010: Trunk-based development — main only, no develop

Status: accepted (2026-12-15). Supersedes the branching model of
ADR-0008 (its decision 1 and the trigger half of decision 2).
ADR-0008's gate design — layered jobs, one gate definition,
cached/incremental fast gate — stands unchanged.

## Context

ADR-0008 adopted git-flow with `develop` as a second long-lived
integration branch. In practice the extra branch bought nothing
and cost steadily:

- Every change crossed two pull requests (work branch →
  `develop`, then `develop` → `main`), doubling merge and CI
  bookkeeping for a project that releases from `main` by tag.
- The two long-lived branches drifted and needed back-merges and
  periodic branch archaeology to keep in sync.

Decision by the repo owner (2026-12-15), applied to all five
repos (veltab, veltab-cloud, ExporAI app / www / store): drop
`develop`, develop on the trunk.

## Decision

1. **`main` is the only long-lived branch.** No `develop`, and
   no standing `release/*` / `hotfix/*` branches.
2. **Every change is developed in its own git worktree** on a
   short-lived branch cut from `main` (`feature/*`, `fix/*`,
   `chore/*`; slug names the change, not the author) and returns
   to `main` by pull request. No direct pushes to `main`.
3. **Merging finishes the job**: the branch is deleted locally
   and remotely, and the merger verifies three-way consistency —
   remote `main` = local `main` = the latest release state
   (release tags are cut from `main`; a merged change is in
   `main` and nowhere else).
4. **CI triggers**: pushes to `main` only, and pull requests
   targeting `main` only. Work-branch pushes run no CI. Job
   layering (`fast` gates the heavy jobs), per-ref
   `cancel-in-progress: true`, and `paths-ignore` for docs-only
   changes are unchanged from ADR-0008.
5. The release-tag workflows (`v*`, `pkg-v*`) are outside this
   model and unchanged.

## Consequences

- One PR per change; back-merge and branch-sync chores are gone.
  Branch hygiene is part of "done", not a periodic cleanup.
- There is no integration buffer in front of `main`. Mitigation
  is the unchanged gate design: the full gate runs on every PR
  to `main` before it merges.
- A broken `main` blocks everyone instead of just the next
  release. Mitigation: worktrees keep in-flight work off the
  trunk, and a fix follows the same flow (branch from `main`,
  PR, merge, delete) — there is no hotfix branch class anymore.
