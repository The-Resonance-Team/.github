# AGENTS.md - The Resonance Team .github

Guide for AI agents contributing to this repository. This repo is the org's
shared GitHub automation and standards home; changes here affect every
Resonance Team repository.

## What lives here

- `.github/workflows/` - reusable workflows (`workflow_call` only).
- `.github/actions/` - composite actions shared by the workflows and by repos.
- `docs/` - standards; `docs/ci/` documents the shared workflows.

## Working rules

1. **Reusable workflows never trigger on their own.** Every shared file in
   `.github/workflows/` declares `on: workflow_call` (plus nothing else).
   `self-ci.yml` is the single exception: it has repo triggers and only
   validates the library itself. Callers own `push`/`pull_request` triggers,
   concurrency, and permissions.
2. **Callers pin the moving major tag `@v1`.** Safe changes move the tag;
   breaking changes to an input or job output bump to `v2`.
3. **Action refs are latest-major tags, not inline SHAs.** After changing any
   `uses:`, regenerate `.github/workflows/actions.lock` with
   `gh actions-lock` and commit both together. Never hand-edit the lockfile.
4. **Validate before commit:** `actionlint .github/workflows/*.yml`.
5. **Default permissions to `contents: read`** and widen per job. Every job
   sets `timeout-minutes`.
6. **Conventional commits** (`feat:`, `fix:`, `chore:`, `docs:`).

## Agent skills

### Issue tracker

GitHub issues in this repo, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
