# ADR 0009: Bun as the default package manager

- **Date:** 2026-12-08
- **Status:** accepted
- **Supersedes in part:** ADR 0008 (its "pnpm workspaces" aspect)

## Context

TypeScript projects in the org used pnpm as the default. Bun has since
become the runtime, package manager, test runner, and bundler in one
binary, and most active repos (VibeHost, context-foundry, Ecopick,
XaDaoXa, giasuanhminh, discord.js-selfbot) already run on bun. Keeping
two package managers doubles the toolchain, lockfile formats, CI setup,
and Docker install steps.

## Decision

Bun is the default package manager for every new TypeScript project:
`bun.lock`, `packageManager: bun@1.x` in `package.json`, bun workspaces
for monorepos.

Existing pnpm projects keep working unchanged and migrate to bun as a
separate, per-repo refactor (packageManager field, lockfile, workspace
file, `pnpm-workspace.yaml` settings, CI install steps, Dockerfile).
No new pnpm projects.

The shared CI library follows the same default: `_ci-node` and
`ci-nextjs` default to `package-manager: bun`, with pnpm selectable
while old repos remain.

## Consequences

- **Positive:** one toolchain and lockfile format across the org; faster
  installs; the shared workflows match what most repos run.
- **Negative:** pnpm-specific guidance (`pnpm-workspace.yaml`
  `overrides`, `minimumReleaseAge`, `allowBuilds`) still applies to
  unmigrated repos until the refactor lands.
- **Negative:** each migration touches package manager, lockfile,
  workspace config, CI, and Docker; it must be done per repo with a green
  CI run.
