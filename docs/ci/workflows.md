# Workflow catalog

All paths are `.github/workflows/<name>.yml` in this repo. Call them with
`The-Resonance-Team/.github/.github/workflows/<name>.yml@v1`.

## CI profiles

| Workflow | Purpose |
|---|---|
| `ci-bun.yml` | Bun/TypeScript: lint, typecheck, test, optional build/e2e |
| `ci-nextjs.yml` | Next.js on pnpm: same jobs with Next defaults |
| `ci-workers.yml` | Cloudflare Workers on Bun: checks + Wrangler dry-run, aggregate `gate` |
| `ci-python.yml` | Python on uv: ruff, optional typecheck, pytest |
| `ci-flutter.yml` | Flutter: analyze, test, optional build |
| `ci-docs.yml` | Static docs: install, build, upload artifact, aggregate `verify` |

Every profile accepts `paths` (newline-separated paths-filter globs),
`working-directory`, `runner`, `timeout-minutes`, and per-job command overrides.
An empty command skips that job.

Manual `workflow_dispatch` runs skip the path filter and run every job: there
is no base commit to diff against.

`runner` is the single label (or runner-group name) every job runs on, default
`ubuntu-latest`. Repos using the shared self-hosted fleet pass
`runner: self-hosted`; repo-scoped runners use their own label such as
`hub-ci`. There is no automatic fallback: a job queued for a label no runner
carries waits indefinitely, so leave the default when the runner is not always
available.

**Public repos with self-hosted runners:** a shared workflow runs with the
caller's `github` context, so it cannot know which repository called it and
cannot add a repo-specific fork guard. Guard the calling job instead - a fork
PR must never execute on a persistent runner (it can read secrets, the
workspace and other jobs' files):

```yaml
jobs:
  ci:
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    uses: The-Resonance-Team/.github/.github/workflows/ci-bun.yml@v1
    with:
      runner: self-hosted
```

## Security

| Workflow | Trigger it on | Notes |
|---|---|---|
| `security-codeql.yml` | push main, PR, weekly schedule | `languages` input is a JSON array |
| `security-secret-scan.yml` | push, PR | TruffleHog, verified secrets only |
| `security-dependency-review.yml` | pull_request | Public repos or GHAS; needs a manifest the dependency graph understands (npm, maven, ...). uv-only Python repos get 403 Forbidden - skip it there |
| `security-scorecard.yml` | weekly schedule, branch_protection_rule | Public repos only |

## Automation

| Workflow | Trigger it on | Notes |
|---|---|---|
| `pr-hygiene.yml` | pull_request_target, daily schedule | Conventional title, size label, first-timer welcome, stale sweep |
| `release-npm.yml` | push tags `v*` | Tag must equal `v` + package.json version; publishes with provenance and creates the GitHub release |
| `deploy-workers.yml` | push main or dispatch | Runs in the caller's `environment`; needs Cloudflare secrets |

## AI review (v2)

| Workflow | Trigger it on | Notes |
|---|---|---|
| `ai-review.yml` | pull_request (opened, synchronize, ready_for_review, reopened, converted_to_draft), `/review` comment, workflow_dispatch | Ordinary free OpenCode models first; cheapest eligible Go only after all free routes are unavailable. Drafts, forks, and confirmed small non-sensitive text changes are skipped |
| `ai-review-patch.yml` | called as a second job after a review | Opt-in fix commit on the reviewed commit, pushed to the PR branch. The caller job grants `contents: write`; same-repo PRs only |

All shared review and patch entry points default to `model-policy: free-first`:

1. Fetch the catalog and select every eligible tool-capable **ordinary**
   `opencode/*` model with zero input and output price in every advertised tier.
   Models are ranked by active status and release date. Nothing is silently cut
   off after ten candidates, so an older free model such as Big Pickle is tried.
   `opencode-go/*` promotions do not jump ahead of ordinary free models.
2. Try the ordinary free models across the configured keys. A successful free
   run never checks Go entitlement or invokes a Go model. The supervisor reads
   only OpenCode's ANSI-prefixed Error/retry status lines, never raw stderr tool
   commands or tool output (which include the diff and file contents); a
   rate-limit retry with no response is stopped so the next free route can run.
   Private attempt servers and their process groups are stopped, not the runner
   or another job's OpenCode server.
3. **Only when all ordinary free routes are unavailable**, resolve the cheapest
   eligible included Go model for a key with active Go access. Rank current prices
   by one million cold input plus one million output tokens. Models need tools,
   positive included allowance, no training, and no restricted/Global-only region
   requirement. Unknown, negative, or non-finite prices are rejected. The current
   lowest score is `opencode-go/hy4-flash`; it is not hard-coded.
4. If the free stage is exhausted and no Go key/model can run, fail the workflow.
   A catalog/configuration failure does not prove free models unavailable and
   fails without paid fallback. A failed free attempt's partial output is never
   accepted or posted; remaining ordinary free routes are still tried, and Go is
   resolved only after every ordinary free route fails. A partially modified
   working tree fails the patch immediately, and a partial Go attempt is not
   retried on another paid route. No more expensive Go model is tried.

The policy never selects ordinary Console paid models or enables balance overage.
It does not change workspace privacy. Set `model-policy: free` to disable Go
fallback. An eligible ordinary free model override changes the free order, not
the provider boundary; a Go override is deferred until free exhaustion. Effort
follows diff size and is clamped to the selected model's capabilities.

Review failures are not hidden by `continue-on-error`. Review and patch jobs
default to a 45-minute timeout; callers can override it. Each model attempt also
has an idle (150-second) and total (15-minute) deadline, and unknown runtime
failures do not authorize paid fallback. If a deadline interrupts progress, the
runner discards that output and tries the next free route, subject to the same
working-tree and Go limits. A zero exit still requires a complete review marker,
summary and findings array. Malformed reports can retry free routes but never
justify Go access. Workflow-file findings need a maintainer to apply the fix;
if a patch touches `.github/workflows/`, the patch job pushes no changes and
warns in the job summary, so a maintainer must apply the findings manually.
Logs show bounded attempt metadata (outcome, reason label, exit code/signal, byte counts and elapsed seconds), not request content or keys.

The small-change filter runs before checkout, key retrieval, and model use. It
skips automatic review only when the current PR diff has 1–10 added plus deleted
lines across at most two modified files with complete, consistent text patches.
Added, removed, renamed, binary, or unknown changes remain reviewable. Workflow,
auth, security, permission, dependency, executable, and infrastructure paths or
sensitive changed text always retain review. Unavailable metadata and head races
also retain review; the filter is conservative, not a security proof.

Use `small-change-max-lines: 0` to disable the filter or `force-review: true`
to override it. Authorized `/review` comments and manual dispatches always
review, even for a small change. Callers must include `synchronize` so a later
push is evaluated again; the threshold applies to the PR diff, not just that push.

**Migration:** these defaults require `ai-review.yml@v2` and
`ai-review-patch.yml@v2`. `v1` remains at its legacy free/advisory behavior. Other
CI profiles can remain on `v1`. Migrate a caller with the checked dry-run tool
`./.github/scripts/migrate_review_v2.py --file <path> --expect <reference-count>`;
add `--write` after inspecting the result. It updates only AI-review refs and
adds push re-evaluation events, not runner routing or unrelated CI profiles.

Big Pickle is currently free for a limited time, not permanently free, and its
free-period data may be used to improve the model. The v1 free policy
ranks releases newest first and caps the candidate output at ten; an older
free model can therefore be omitted. See the current
[Console model terms](https://opencode.ai/docs/console/models/).

The review job gets the model key but read-only permissions, the post job
gets write permissions but no model key, and only the opt-in patch job
pushes. `ai-review.yml`'s old `patch` input is deprecated: it only writes a
warning. Call `ai-review-patch.yml` as a second job instead (snippet below).
The runner is automatic: public repos run on the free GitHub-hosted
runner (`ubuntu-latest`), private repos on the shared `self-hosted` fleet
unless `runner` is passed.

## Caller snippets

### CI

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened, ready_for_review, converted_to_draft]
concurrency:
  group: ci-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
jobs:
  ci:
    uses: The-Resonance-Team/.github/.github/workflows/ci-bun.yml@v1
    with:
      paths: |
        - 'src/**'
        - 'package.json'
        - 'bun.lock'
```

### PR hygiene

```yaml
name: PR hygiene
on:
  pull_request_target:
    types: [opened, edited, synchronize, reopened]
  schedule:
    - cron: '17 3 * * *'
permissions:
  contents: read
  pull-requests: write
  issues: write
jobs:
  hygiene:
    uses: The-Resonance-Team/.github/.github/workflows/pr-hygiene.yml@v1
```

`pull_request_target` is safe here because the workflow never checks out PR
code: it reads the event payload and calls the API only.

**Public repos:** `pull_request_target` startup-fails in public repositories
(verified Dec 2026: vietnam-knowledge-commons fails every PR hygiene run while
private VibeHost succeeds; a scratch repo reproduced it with a minimal inline
workflow, started running once made private, and ran plain `pull_request`
fine while public). Call `pr-hygiene` from `pull_request` there instead:
title check and stale sweep work, and label/comment writes are best-effort
because fork PRs get a read-only token. Keep `pull_request_target` for
private repos, where fork PRs can be labelled.

Both `pull_request_target` and `schedule` run the workflow as it exists on
the **default branch**, so this file only starts working after it merges.

### Security

```yaml
name: Security
on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: '23 4 * * 1'
jobs:
  codeql:
    permissions:
      contents: read
      security-events: write
      packages: read
      actions: read
    uses: The-Resonance-Team/.github/.github/workflows/security-codeql.yml@v1
  secrets:
    permissions:
      contents: read
    uses: The-Resonance-Team/.github/.github/workflows/security-secret-scan.yml@v1
  deps:
    if: github.event_name == 'pull_request'
    permissions:
      contents: read
      pull-requests: write
    uses: The-Resonance-Team/.github/.github/workflows/security-dependency-review.yml@v1
  scorecard:
    if: github.event_name == 'schedule' && !github.event.repository.private
    permissions:
      contents: read
      security-events: write
      id-token: write
      actions: read
    uses: The-Resonance-Team/.github/.github/workflows/security-scorecard.yml@v1
```

**Caller permissions cap the called workflow.** A shared workflow can only use
permissions the caller granted (directly or through the repo default), so grant
at least the per-job minimum shown above, `contents: write` + `id-token: write`
for releases, and `pull-requests: write` + `issues: write` for PR automation.

### Release

```yaml
name: Release
on:
  push:
    tags: ['v*']
permissions:
  contents: write
  id-token: write
jobs:
  release:
    uses: The-Resonance-Team/.github/.github/workflows/release-npm.yml@v1
    secrets:
      npm-token: ${{ secrets.NPM_TOKEN }}
```

### Deploy

```yaml
name: Deploy
on:
  push:
    branches: [main]
concurrency:
  group: production-deploy
  cancel-in-progress: false
jobs:
  deploy:
    uses: The-Resonance-Team/.github/.github/workflows/deploy-workers.yml@v1
    with:
      environment: production
    secrets:
      cloudflare-api-token: ${{ secrets.CLOUDFLARE_API_TOKEN }}
      cloudflare-account-id: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

### AI review

```yaml
name: AI review
on:
  pull_request:
    types: [opened, synchronize, ready_for_review, reopened, converted_to_draft]
  issue_comment:
    types: [created]
  workflow_dispatch:
    inputs:
      pr:
        description: PR number
        required: true
permissions:
  contents: read
  pull-requests: write
  issues: write
  id-token: write   # Infisical OIDC fallback for the model key
concurrency:
  group: ai-review-${{ github.event.pull_request.number || github.event.issue.number || inputs.pr || github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  review:
    uses: The-Resonance-Team/.github/.github/workflows/ai-review.yml@v2
    with:
      pr-number: ${{ inputs.pr }}
      # model: ${{ vars.OPENCODE_MODEL }}
      # variant: ${{ vars.OPENCODE_VARIANT }}
    secrets:
      OPENCODE_API_KEY: ${{ secrets.OPENCODE_API_KEY }}
      OPENCODE_API_KEY_2: ${{ secrets.OPENCODE_API_KEY_2 }}
      OPENCODE_API_KEY_3: ${{ secrets.OPENCODE_API_KEY_3 }}
  # Opt-in: push a fix commit for the review findings.
  patch:
    needs: review
    if: needs.review.outputs.run == 'true' && needs.review.outputs.findings != '' && needs.review.outputs.findings != '0'
    permissions:
      contents: write
      pull-requests: write
    uses: The-Resonance-Team/.github/.github/workflows/ai-review-patch.yml@v2
    with:
      pr-number: ${{ needs.review.outputs.pr }}
      head-sha: ${{ needs.review.outputs.head-sha }}
      model: ${{ needs.review.outputs.model }}
      variant: ${{ needs.review.outputs.variant }}
    secrets:
      OPENCODE_API_KEY: ${{ secrets.OPENCODE_API_KEY }}
      OPENCODE_API_KEY_2: ${{ secrets.OPENCODE_API_KEY_2 }}
      OPENCODE_API_KEY_3: ${{ secrets.OPENCODE_API_KEY_3 }}
```

Pass the secrets explicitly (org-level `OPENCODE_API_KEY`, plus optional
`OPENCODE_API_KEY_2`/`_3` for rotation) rather than `secrets: inherit`, which
forwards every secret the caller can see to the called workflow.
When no key is passed (private repos on the Free plan cannot read org secrets),
the action fetches `OPENCODE_API_KEY` from Infisical through GitHub OIDC, which
needs `id-token: write` in the caller. Comment-triggered runs use the
workflow file on the default branch, and `/review` is authorized by the
commenter's real repository permission. A patch commit is pushed with
`GITHUB_TOKEN`, so it does not start new workflow runs - rerun CI manually
if the repo requires it.
