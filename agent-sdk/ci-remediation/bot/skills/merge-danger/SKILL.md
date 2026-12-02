---
description: Use when deciding `oneWayFiles` for `launch_fix` or `finalize_fix`. Explains two-way vs one-way doors, deterministic host rules, and how mixed fixes split into stacked pull requests.
metadata:
  credits:
    skill: pr
    author: Matt Pocock
    url: "https://github.com/mattpocock/skills/blob/main/skills/engineering/pr/SKILL.md"
---

# Merge danger

Fix PR bodies follow the Summary / Evidence / Merge Danger template from Matt Pocock's `pr` skill. Host code classifies every changed file in the Cloud Agent's diff and renders the template; you supply judgment via `oneWayFiles`.

## Doors

A **two-way door** is cheap to revert: reverting the commit restores the old state and nothing else moved. A **one-way door** changes something costly to unwind or something a human must sign off on (dependencies, migrations, contracts, infra, weakened checks, or behavioral judgment calls).

| Door | What happens once the fix PR's CI is green |
| --- | --- |
| **two-way** | Auto-merged into the failing PR branch by host code (when `autoMerge.enabled` is true); otherwise waits for a human |
| **one-way** | Always waits for a human to review and merge — never auto-merged |

## Deterministic host rules (cannot be weakened)

Host code classifies a file as **one-way** automatically whenever:
- Its path matches a built-in one-way category (manifests/lockfiles, migrations/schemas, API specs, IaC/containers/deploy configs, shell scripts, build/test/lint configs, snapshots) or `oneWayPaths` in `bot/lib/config.ts`.
- The change deletes or renames the file (test deletions/renames are blocked outright).
- Added lines contain suppression markers (`@ts-ignore`, `eslint-disable`, `.skip`, `noqa`, etc.) or removed lines drop test assertions.
- Added lines contain risky constructs (`eval`, child-process exec, outbound fetch, env reads) when `riskyContent: "review"` (in default `"reject"` mode, those are rejected outright).
- The combined two-way files exceed `twoWayMaxFiles` or `twoWayMaxChangedLines` (all files become one-way).
- Triage or the Cloud Agent listed the path in `oneWayFiles`.

## When to add a path to `oneWayFiles`

A fix lands on the author's PR branch (not `main`), and the author's PR is still reviewed before reaching `main`. Do not flag a file solely because the code is important. Leave it two-way when the PR's own tests, types, or description clearly settle the intended behavior (e.g., missed rename, wrong import, off-by-one pinned by a test).

Add a path to `oneWayFiles` when:
- The right behavior is a judgment call not settled by the PR's tests or description.
- The fix changes behavior in code the PR did not touch (beyond updating a call site for a PR rename/signature change).
- It changes a default, limit, timeout, feature flag, permission check, or stored/serialized data shape.
- It touches an area your organization rules require human review for.
- You are genuinely unsure whether one of the above applies.

## Mixed fixes and stacking

When a Cloud Agent's diff contains both two-way and one-way files, host code splits it into two stacked PRs:

```text
failing PR branch
└── Part 1: two-way files     (can auto-merge once its own CI is green)
    └── Part 2: one-way files (stacked on Part 1; always awaits human review)
```

Split only works cleanly when Part 1 alone passes CI (e.g., Part 2 is a companion schema/contract/migration). If the two-way files cannot compile or pass CI without the one-way files, Part 1 will fail CI and create noise — in that case, list all coupled files in `oneWayFiles` so host code opens a single one-way PR instead.
