# Agent instructions

**The source of truth for agent instructions in this repo is [`.cursor/rules/`](.cursor/rules/).**
This file and `CLAUDE.md` are pointers only; add or change rules in `.cursor/rules/`.

| Rule | Applies | Covers |
| --- | --- | --- |
| [`sync-before-code-changes`](.cursor/rules/sync-before-code-changes.mdc) | always | Fetch origin, compare branches, check whether the PR merged |
| [`recover-from-merged-branch`](.cursor/rules/recover-from-merged-branch.mdc) | on request | Stash-and-restart when a branch's PR already merged |
| [`write-tests`](.cursor/rules/write-tests.mdc) | always | Every change ships with tests; which layer to test at |
| [`modular-design`](.cursor/rules/modular-design.mdc) | always | Declare a concept once and derive the rest; SOLID as a review lens |
| [`greed-architecture`](.cursor/rules/greed-architecture.mdc) | globs | Content model, BFF, CMS, seed, CDK, verification |

Human-facing docs: [`README.md`](README.md) and [`docs/`](docs/). The sibling repo `../mycota`
publishes the `@bubltec/mycota-*` packages this app consumes.
