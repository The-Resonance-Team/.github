# Domain Docs

How engineering skills consume this repo's domain documentation while exploring.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root (or `GLOSSARY-MAP.md` for multi-context repos: read each relevant per-context `GLOSSARY.md`).
- **`docs/adr/`**: read ADRs that touch the area you are about to work in.

If any of these don't exist, proceed silently - don't flag their absence.
`/domain-modeling` creates them lazily when terms or decisions actually get resolved.

## Layout

Single-context (this repo):

```
/
├── GLOSSARY.md
├── docs/adr/
└── src/
```

Multi-context repos keep a root `GLOSSARY-MAP.md` pointing at per-context
`GLOSSARY.md` + `docs/adr/` pairs.

## Use the glossary's vocabulary

When your output names a domain concept (issue title, refactor proposal,
hypothesis, test name), use the term as defined in `GLOSSARY.md` instead of a
synonym it avoids. A missing concept is a signal: either you're inventing
language (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly instead of
silently overriding it:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because..._
