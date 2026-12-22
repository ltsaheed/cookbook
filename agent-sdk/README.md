# Agent SDK

Copyable agents built with [`@grok/agent-sdk`](https://cursor.com/docs/agent-sdk). Each example is its own pnpm project: behavior lives in `bot/`, and unit tests live in `test/`. Model-turn evals, when the template has them, live in `evals/`.

Agent SDK loads files by path. [Coding standards](CODING-STANDARDS.md) are the layout contract for this folder. Bugbot reviews changes here with [`.cursor/BUGBOT.md`](.cursor/BUGBOT.md) and flags an example that drifts from that tree.

Scaffold a new example from this directory:

```bash
npx --yes "@grok/agent-sdk@0.7.4" init ./<slug> --json
```

Use Node 22.13 or newer. Model turns need a Cursor API key (`CURSOR_API_KEY`). `agent-sdk validate` does not.

## Examples

Examples land as sibling directories of this file. Each one has a README, `pnpm-lock.yaml`, `bot/agent.ts`, `bot/instructions.md`, and `test/`. `pnpm check` runs typecheck, tests, and `agent-sdk validate`.

### [CI remediation](ci-remediation)

Watches pull request CI. When a run fails, it triages the failure, has a Cursor Cloud Agent write and test a fix, and opens a fix pull request against the failing branch.

### [Design agent](design-agent)

Designs new screens and draws them in Figma, using only the colors, fonts and components on your brand page. Starts from a Slack mention or the Linear label `ui-design-required`. It does not write app code.

### [FinOps analysis bot](finops-analysis-bot)

A daily 20:00 UTC reporter. It reads one day of Cursor agent turn and session runs, computes one report object, and posts a Slack thread from it: a parent message with the headline figures and one PNG chart per section.

### [SonarQube fix](sonar-fix)

Watches GitHub Actions builds on the default branch, fixes the SonarQube Cloud issues a merge introduced, and opens one combined pull request for review.

### [Test coverage](test-coverage)

Looks each weekday for risky, untested code in recently merged pull requests and records a test proposal per repository. It does not write the tests.

### [Ticket breakdown](ticket-breakdown)

Breaks a Jira ticket into well-scoped, estimated children.

### [Ticket builder](ticket-builder)

Picks up a Linear issue labelled `cursor-build`, checks that it is ready, claims it, and replies with an implementation brief. It does not write code.
