# Rollout matrix

Adoption order and per-repo applicability. Source inventory: 41 top-level
checkouts, 329 workflow files (Dec 2026).

## Applicability rules

- **Every repo**: a CI profile caller, `pr-hygiene`, `security-secret-scan` on
  push/PR, and `.github/dependabot.yml` (github-actions ecosystem).
- **Runners**: public repos use GitHub-hosted runners (free quota for standard
  runners); private repos pass `runner: self-hosted` to shared workflows
  (the org fleet carries the `self-hosted` label; `runner` also accepts
  hosted labels and repo-scoped labels such as `hub-ci`). There is no
  automatic fallback for a label no runner carries.
- **Public repo**: add `security-codeql` (JS/TS, Python, Java, Rust...) and
  `security-dependency-review` on PRs; `security-scorecard` weekly.
- **Private repo**: CodeQL, dependency review, and code scanning need GitHub
  Advanced Security on the free plan - skip them, keep the secret scan.
- **Publishes packages/binaries**: add `release-npm` (or keep a bespoke
  signed release).
- **Deploys an app**: add `deploy-workers` or keep the existing deploy,
  always behind an `environment`.

## Phases

1. **Phase 0 - source of truth** (this PR): workflows, actions, catalog,
   `v1` tag, dependabot.
2. **Phase 1 - pilots** (PRs opened, reviewed, merged):
   `VibeHost`, `ragflow-dashboard`, `vietnam-knowledge-commons`,
   `tallylane`, `UniversityHealthService`.
3. **Phase 2 - org repos**: The-Resonance-Team, the-aris-club, discord-ts-dev
   repos in the table.
4. **Phase 3 - personal repos**: xirothedev repos with active work.
5. **Phase 4 - forks**: reference only; add-on workflows with distinct names
   where needed, never edits to upstream-owned files.
6. **Phase 5 - pnpm to bun**: migrate remaining pnpm repos to bun
   (ADR 0009): packageManager field, lockfile, workspace config, CI install
   steps, Dockerfile, one green CI run per repo.

## Matrix

| Repo | Vis | Tier | CI profile | Security | Notes |
|---|---|---|---|---|---|
| VibeHost | priv | adv | ci-bun | +secret scan (has SF) | pilot; existing deploy kept |
| ragflow-dashboard | priv | std | ci-nextjs | +secret scan | pilot; Next.js + Docker |
| vietnam-knowledge-commons | pub | bare | ci-python | +codeql, +dep-review, +scorecard | pilot; no permissions/timeouts today |
| tallylane | priv | std | add-on only | +secret scan | pilot; iOS signing stays bespoke |
| UniversityHealthService | pub | bare | (Java - bespoke for now) | +secret scan, +dep-review | pilot; no permissions/timeouts today |
| BenhVienPhuThoProMax | priv | std | ci-nextjs | +secret scan | |
| BenhVienPhuTho-Skills | pub | bare | ci-python? (scripts) | +dep-review, +scorecard | |
| contextiva (context-foundry) | priv | adv | ci-bun | +secret scan | already has _deploy/_release gates |
| dungthutuc | priv | bare | ci-bun | +secret scan | self-hosted runner |
| Ecopick-Platform | priv | adv | ci-bun | +secret scan | has deploy + semantic-pr |
| giasuanhminh | priv | std | ci-nextjs | +secret scan | |
| graveshift | pub | adv | ci-bun | +dep-review, +scorecard | has CodeQL |
| TaxEasy-Platform | priv | std | ci-nextjs | +secret scan | |
| XaDaoXa-Platform | priv | adv | ci-bun | +secret scan | has restore-drill |
| aris-web | pub | bare | ci-nextjs | +codeql, +dep-review, +scorecard | |
| CareAI | priv | std | ci-nextjs + ci-python | +secret scan | firmware Python |
| flare-chronos | pub | std | ci-bun | +codeql, +dep-review, +scorecard | |
| the-aris-bot | priv | bare | ci-nextjs | +secret scan | |
| discord.ts | pub | adv | ci-bun | +dep-review (has CodeQL, scorecard) | |
| discord.js-selfbot | pub | adv | ci-bun | +dep-review, +scorecard | has CodeQL + secret scan |
| hub | priv | std | ci-bun | +secret scan | rules repo |
| opencode-office-plugin | pub | bare | ci-bun | +codeql, +dep-review, +scorecard | |
| openmod-vn | pub | bare | ci-python | +codeql, +dep-review, +scorecard | |
| openoffice | pub | adv | ci-bun | +dep-review, +scorecard | opencode-derived |
| orca-discord-presence | pub | adv | ci-bun | +dep-review, +scorecard | has CodeQL |
| owobot-tools | priv | std | ci-bun | +secret scan | vendored references excluded |
| payment-gateway | priv | bare | ci-bun | +secret scan | |
| portfolio (me) | pub | std | ci-nextjs | +codeql, +dep-review, +scorecard | has deploy |
| restosuite | priv | std | ci-nextjs | +secret scan | |
| TheResonanceTeam | priv | bare | ci-bun | +secret scan | |
| ai-coding-interviews | pub | bare | ci-bun | +dep-review, +scorecard | |
| xirothedev | pub | bare | - | +scorecard | profile assets only |
| opencode / orca / openoffice forks | pub | adv | - | - | reference only; upstream owns the files |

Worktrees (`VibeHost-pr242`, `context-foundry-read-eligibility`,
`opencode-machine-link`, `opencode-formatter-stale-edits`, `discord-api-watch`)
are never edited directly: work happens in a worktree off the parent repo's
`main` and lands as a PR.
