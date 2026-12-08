# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those
roles to the label strings used in this repo's issue tracker.

| Canonical role | Label in our tracker | Meaning |
| -------------- | -------------------- | ------- |
| `needs-triage` | `needs-triage` | Maintainer needs to evaluate this issue |
| `needs-info` | `needs-info` | Waiting on the reporter for more information |
| `ready-for-agent` | `ready-for-agent` | Fully specified, ready for an AFK agent |
| `ready-for-human` | `ready-for-human` | Requires human implementation |
| `wontfix` | `wontfix` | Will not be actioned |

When a skill mentions a role ("apply the AFK-ready triage label"), use the
corresponding label string from this table.

Some older repos still use the `triage/*` vocabulary from `docs/workflow.md`
(`triage/needs-investigation`, `triage/accepted`, `triage/blocked`,
`triage/duplicate`, `triage/wont-fix`). Until they migrate, map roles to that
vocabulary in that repo's own copy of this file.
