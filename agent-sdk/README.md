# Agent SDK examples

Six ready-to-copy AI agents built with [`@grok/agent-sdk`](https://cursor.com/docs/agent-sdk). Each one takes a routine engineering job, such as diagnosing a failed build or splitting up a ticket, and does the groundwork so a person can review the result.

## Why these exist

Building an agent from scratch means deciding what starts it, what it may touch, how to test it, and how to deploy it. These examples have already made those choices. Copy the one closest to your problem, change its settings, and run it on your own repositories or tickets.

They are templates, not finished products. Each README says what has been tested and how to roll the agent out safely.

## Pick an example

| Agent | Problem it solves | When it runs | What you get |
| --- | --- | --- | --- |
| [CI remediation](ci-remediation) | Developers stop their work to investigate failed pull request checks | When a pull request's GitHub Actions checks fail | A comment explaining the failure, or a tested fix pull request |
| [FinOps analysis bot](finops-analysis-bot) | Nobody can easily see what AI agents cost, or which team or model is spending the money | Every day at 20:00 UTC | A Slack message with the main figures and six charts in its thread |
| [SonarQube fix](sonar-fix) | Code quality issues get merged and pile up | When a GitHub Actions build finishes for code on the default branch | One pull request that fixes the issues the merge introduced |
| [Test coverage](test-coverage) | Risky code is merged without tests, and nobody notices | 10:00 UTC, Monday to Friday | At most one test proposal per repository. It does not write the tests |
| [Ticket breakdown](ticket-breakdown) | Splitting a large Jira ticket into small, estimated ones takes a long time | When a person gives it a Jira ticket key | A list of proposed child tickets. It does not change Jira |
| [Ticket builder](ticket-builder) | Work starts on tickets that are too vague, or without a plan | When someone adds the `cursor-build` label to a Linear issue | An implementation plan, or a comment saying what the ticket is missing. It does not write code |

## Try one

You need Node 22.13 or newer and pnpm 10.

```bash
cd agent-sdk/<example>
pnpm install
pnpm check
```

`pnpm check` checks the types, runs the tests, and confirms that Agent SDK can load the project. It needs no accounts or keys.

To run the agent with a real model, sign in with `npx agent-sdk login` or set `CURSOR_API_KEY`. Most examples also need GitHub, Jira, Linear, SonarQube, or Slack connected. The example's README lists what it needs.

To run an agent all the time, deploy it to Cursor hosting with `npx agent-sdk deploy`. Your Cursor team needs agent hosting turned on.

## What is in each example

Each example is its own pnpm project:

- `README.md`: why the agent exists, how it works, and how to set it up
- `bot/agent.ts`: the agent's settings
- `bot/instructions.md`: what the model is told to do
- `bot/`: everything else the agent uses, such as its tools, schedules, and connections
- `test/`: tests that run without a model or network access
- `evals/`: test conversations that check the agent's behavior, in the examples that have them

## Add an example

Create a new project from this directory:

```bash
npx --yes "@grok/agent-sdk@0.7.4" init ./<slug> --json
```

Agent SDK finds files by their location, so the folder layout matters. Follow the [coding standards](CODING-STANDARDS.md). Bugbot reviews changes here using [`.cursor/BUGBOT.md`](.cursor/BUGBOT.md) and flags an example that doesn't follow the layout.
