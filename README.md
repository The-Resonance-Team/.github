# The Resonance Team - .github

Organization-wide community health files, shared engineering standards, and the
reusable GitHub Actions library that every Resonance Team repository calls.

We are a product engineering organization shipping AI-powered experiences
across web, mobile, and Zalo Mini App. Based in Vietnam.

## What lives here

| Path | What it is |
|---|---|
| `profile/README.md` | Org landing page on github.com/The-Resonance-Team |
| `docs/` | Engineering standards: stack, architecture, workflow, CI, security, infra |
| `docs/ci/` | Shared workflow catalog, stack profiles, rollout matrix |
| `docs/agents/` | Agent conventions: issue tracker, triage labels, domain docs |
| `.github/workflows/` | Reusable CI/CD workflows (`workflow_call`). Repos call them; they never trigger here |
| `.github/actions/` | Composite actions: `setup-bun`, `setup-node`, `setup-uv` |
| `.github/ISSUE_TEMPLATE/`, `.github/PULL_REQUEST_TEMPLATE.md` | Default templates inherited by every org repo |

## Using the shared workflows

Call a profile from your repo workflow, pinned to the moving major tag:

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
```

- Catalog and caller snippets: [docs/ci/workflows.md](docs/ci/workflows.md)
- Stack profiles: [docs/ci/profiles.md](docs/ci/profiles.md)
- Per-repo rollout: [docs/ci/rollout.md](docs/ci/rollout.md)

## Standards

- [Tech stack](docs/tech-stack.md) - stack table, per-layer defaults
- [Architecture](docs/architecture.md) - system shape and data flow
- [New app checklist](docs/new-app-checklist.md) - bootstrap recipe
- [Workflow](docs/workflow.md) - branch, commit, review, issue conventions
- [Developer loop](docs/developer-loop.md) - inspect, change, prove, hand off
- [CI/CD](docs/ci/README.md) - shared pipelines and their design principles
- [Infrastructure](docs/infrastructure.md) - VPS, Compose, TLS, deploy
- [Security](docs/security.md) - secrets, access, dependency policy
- [ADR log](docs/adr/) - why we chose what we chose

## For agents

[AGENTS.md](AGENTS.md) is the guide for AI agents working in this repo and in
org repos; [GLOSSARY.md](GLOSSARY.md) defines the shared vocabulary.

## Contact

Open an issue in this repository or reach the team on Discord.
