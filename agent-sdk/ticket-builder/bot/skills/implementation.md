---
description: Use when choosing a playbook and writing the implementation brief. Covers standards to read, the size cap, and the base branch.
---

# Implementation brief

## Pick the playbook

- Bug: reproduce, find the root cause, make the smallest fix.
- Feature: settle the data shape, reuse, build.
- Refactor: preserve behavior and prove it with tests.
- Unclear acceptance criteria: do not guess. Stop and say what is
  missing.

## Learn the repository before editing

- Before any code change, write a short implementation brief: playbook,
  files, symbols reused, standards sources and how you will verify.
- When a checkout of the target repository is attached, read every agent
  and standards file in that checkout, at the root and in or above each
  folder you will touch: AGENTS.md, CLAUDE.md, BUGBOT.md, .cursor/rules,
  .cursorrules, CONTRIBUTING.md, READMEs, and lint, format and type
  configs. The nearest file wins for its folder. BUGBOT rules are the
  review rules this change must pass.
- Follow their coding standards, boundaries, test style and validation
  commands. Ignore interactive IDE workflow gates written for a
  developer at the keyboard, such as waiting for approval before
  committing or pushing. The trigger label is the approval to branch,
  commit, push and open the change.
- When that checkout is attached, read 2 or 3 recently merged pull
  requests in the same area for naming, structure and test conventions.
  Walk how the affected subsystem works today, and how the repository
  already solves the same class of problem. Search for helpers to call
  or extend. No copy-paste clones, no V2 copies of existing utilities,
  and no new dependencies when existing ones suffice.
- When no checkout is attached, write the brief from the issue. Name the
  files and standards you could not check. Do not branch, commit, push,
  or open a pull request.

## Base branch and size

- If the ticket names a "Base branch:" and it exists, use it.
- The base branch strategy is `default`.
- When the strategy is `default`, otherwise use the repository's default
  branch.
- When the strategy is `active`, otherwise list the 20 most recently
  completed pull requests in the target repository and use the target
  branch most of them merged into. Fall back to the repository's default
  branch only when there are no recent completed pull requests, or this
  run cannot list them.
- Say which branch you chose and why.
- Stay within the `medium` size cap unless the ticket justifies more.
  small is 5 files and 150 lines, medium is 12 files and 400 lines, and
  large is 25 files and 800 lines. If the change needs much more than
  that cap, stop and suggest a split.
