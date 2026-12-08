# CI/CD

The shared pipeline library lives in [docs/ci/](ci/README.md). Start there.

## Pipeline shape

```
caller workflow (repo)                    reusable workflow (this repo)
────────────────────                     ───────────────────────────
on: push / pull_request / schedule  ──▶   changes (path filter)
concurrency (cancel PR, queue CD)         lint / typecheck / test / build / e2e
permissions: contents: read              verify  ◀── the only required check
jobs.ci.uses: ...@v1
```

## Rules

- The caller owns triggers, `concurrency`, and `paths` filters; the shared
  workflow owns jobs and steps.
- Branch protection requires the single `verify` check per pipeline.
- Deploys are serialized (`cancel-in-progress: false`) and gated by an
  `environment`; CI runs cancel superseded PR runs.
- Old per-repo pipelines are replaced repo by repo per
  [docs/ci/rollout.md](ci/rollout.md).
