---
description: Use at the start of a CI failure, after reading `get_failure`, to determine why CI failed, whether the PR caused it, and whether to call `launch_fix` or `report_no_fix`.
---

# Triage a CI failure

The goal of triage is one sentence you can defend: "CI failed because X, and the evidence is Y." Until you can write that sentence, do not call `launch_fix` or `report_no_fix`.

## Read the failure in this order

1. **The failed step.** Check which job and step failed first. `Install dependencies` failing is a very different problem from `Run tests` failing.
2. **The first error, not the last.** The end of a log is usually a summary, exit code, and cleanup. Page back with `get_failure({ jobId, page })` if the tail starts after the real error.
3. **The PR diff.** Compare the failing file/symbol against what the PR changed. Overlap points to the PR; zero connection points toward base-branch breakage, flakiness, or CI infrastructure.
4. **The source.** Read only the failing test and code under test with `read_repo_file` (compare `head` and `base` when helpful). Remember: the Cloud Agent VM will have the full repository checkout and shell, so you do not need to read the entire codebase during triage — only enough to confirm root cause, scope, and a verification command.

Logs are redacted before you see them. A `[redacted]` marker replaces something shaped like a credential and is not itself the failure cause.

## Decide `launch_fix` vs `report_no_fix`

| What you see | Likely cause | Action |
| --- | --- | --- |
| Assertion, type, lint, or compile error in code the PR touched | Defect in the PR | `launch_fix` (include a targeted verification command) |
| Same error in untouched code that is already broken on `base` | Base-branch breakage | `report_no_fix` (`needs-design-decision`) |
| Timeout, connection reset, registry 5xx, rate limit | External service outage | `report_no_fix` (`external-service`) |
| Out of disk, killed runner, missing image tool, cancelled job | CI infrastructure | `report_no_fix` (`infrastructure`) |
| Timing/ordering/random/port failure in a test unrelated to the diff | Flaky test | `report_no_fix` (`flaky-test`) |
| Failing test is right and code needs an unspecified product behavior | Product/design decision | `report_no_fix` (`needs-design-decision`) |
| Fix requires editing CI workflows, secrets, agent configs, or denied paths | Policy boundary | `report_no_fix` (`blocked-by-policy`) |
| Clear fix exceeds the limits in the failure report | Too large | `report_no_fix` (`fix-too-large`) |
| Repository mode is `comment-only` | Diagnosis-only mode | `report_no_fix` (`diagnosis-only`) |
| Ambiguous evidence or multiple plausible causes | Unknown | `report_no_fix` (`unknown`) |

Several jobs often share one root cause. When they truly have independent causes, only call `launch_fix` if fixing all of them stays cleanly within the limits; otherwise call `report_no_fix` so you do not open a half-broken PR.

## Writing a strong `launch_fix` brief

Because the Cloud Agent runs autonomously in its own VM:
- State the exact **root cause** and **evidence** (file paths, symbol names, error lines).
- Give crisp, minimal **instructions** naming what should change and what to leave untouched.
- Provide a **verificationCommand** whenever the repository's scripts/tests make one obvious (e.g., `pnpm test src/money.test.ts` or `pnpm typecheck`).
- List any files needing human review in **`oneWayFiles`** (see `merge-danger`).

## Flaky or real

Hold `flaky-test` to a strict bar:
- The failing test has no dependency path to the PR's changed code (imports or shared state), AND
- The failure has a classic nondeterministic shape (race, clock, unordered iteration, port conflict).

If only one holds, read one more file before deciding. If your root cause still says "probably" or "might", read one more file or report `unknown` with what you ruled out.
