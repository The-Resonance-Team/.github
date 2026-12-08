# Stack profiles

Pick one profile per repo. Each maps a stack to a shared workflow and default
commands; override inputs only where the repo differs.

| Profile | Workflow | Defaults |
|---|---|---|
| Bun/TS library or app | `ci-bun.yml` | `bun run lint`, `bun run typecheck`, `bun run test`; build/e2e off |
| Next.js app | `ci-nextjs.yml` | bun by default (`package-manager: pnpm` for unmigrated repos); lint/typecheck/test/build follow the manager; e2e off |
| Cloudflare Worker | `ci-workers.yml` | Bun checks + `wrangler deploy --dry-run` |
| Python service | `ci-python.yml` | `uv sync --frozen`, `uv run ruff check .`, `uv run pytest`; typecheck off |
| Flutter app | `ci-flutter.yml` | stable channel, `flutter pub get/analyze/test`; build off |
| Static docs | `ci-docs.yml` | Bun install, `bun run build`, upload `dist` |

## Rules of thumb

- A repo with both a web app and an API usually wants two callers in one
  `ci.yml` (e.g. `ci-nextjs` with `working-directory: apps/web` and
  `ci-python` with `services/ai`).
- Set `paths` per caller so unrelated half-pipelines skip.
- Mobile repos that need signing keep their signing workflow bespoke and use
  the profile only for analyze/test.
- Empty string inputs skip jobs: pass `test-command: ''` when a repo has no
  tests yet rather than deleting the profile.
