# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with `--label` / `--state` filters.
- **Comment**: `gh issue comment <number> --body "..."`
- **Label**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: comment the explanation first, then `gh issue close <number>`.

Infer the repo from `git remote -v`; `gh` does this automatically inside a clone.
File issues only into The-Resonance-Team or xirothedev repositories - never into a fork's upstream parent.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`: read with `gh pr view <n>` / `gh pr diff <n>`, and use `gh pr comment`, `gh pr edit --add-label`, `gh pr close`.
GitHub shares one number space across issues and PRs, so resolve a bare `#42` with `gh pr view 42` before falling back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as above.
