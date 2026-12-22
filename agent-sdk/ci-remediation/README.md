# CI remediation agent

When the automated checks (CI) on a pull request fail, this [Agent SDK](https://cursor.com/docs/agent-sdk) agent works out why. If the cause is a small bug in the pull request, it has a separate cloud agent write and test a fix, then opens a pull request with that fix **into the author's branch**. Otherwise, it comments with what it found.

> **Status.** Checked with type checks, unit tests, sample failures, and `agent-sdk validate`. It has not been deployed or run against a live repository. Start with `mode: "comment-only"`, which never changes code.

## Why it exists

A failed check interrupts whoever opened the pull request. They have to stop, read long logs, work out whether their change caused it, fix it, and wait for the checks again. Many of these failures are small, such as a missed type or an off-by-one error, and others aren't the author's fault at all.

This agent does the first investigation and, when it is safe, prepares the fix. The author reviews a small pull request instead of searching through logs.

## What it is used for

- **Fixing small mistakes:** type errors, broken logic, or code that no longer matches its tests.
- **Explaining failures it shouldn't fix:** unreliable tests, CI outages, or problems that need a design decision.
- **Trying it without risk:** in `comment-only` mode it diagnoses failures and never changes code.

It helps developers who open pull requests, and platform teams who get asked why CI is red.

**What you get:** a comment with the cause and evidence, or one or two fix pull requests. When a fix pull request closes, the author can also get a Slack message [asking for feedback](#feedback).

## When it runs

When every GitHub Actions pull request workflow on a commit has finished and at least one has failed. It runs again when CI finishes on a fix it opened, to decide what happens next.

It ignores forks, draft pull requests (unless you turn on `includeDrafts`), pull requests opened or triggered by bots, and pull requests from protected branches such as `main` or `release/**`.

## Words used in this README

- **Failing pull request:** the author's pull request whose checks failed.
- **Fix pull request:** the one this agent opens, from a `ci-fix/*` branch into the author's branch.
- **Two-way door:** a small change that is easy to undo. It can merge automatically if you allow that.
- **One-way door:** a change that is hard to undo or needs judgment, such as a database migration. A person always has to merge it.
- **Stack:** two fix pull requests, one on top of the other. The agent splits a fix this way when it contains both kinds of change.
- **Cloud agent:** a Cursor agent on its own temporary virtual machine, where it can edit code and run tests.

The door idea and the pull request template come from [Matt Pocock's `pr` skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/pr/SKILL.md).

## How it works

```mermaid
flowchart TD
  E[A GitHub Actions workflow finishes] --> B{Is it on a ci-fix/* branch?}
  B -- no --> G{All PR workflows finished, one failed,<br/>and the PR is eligible?}
  G -- no --> X[Ignore]
  G -- yes --> T[Find the cause: get_failure, read_repo_file]
  T --> N[report_no_fix: comment with the diagnosis]
  T --> L[launch_fix: start a cloud agent on the failing commit]
  L --> VM[Cloud agent writes and tests a fix on its own branch]
  VM -- cloud agent stops --> F[finalize_fix: code checks the changes]
  F -- breaks a rule --> R0[Comment with the reasons; no fix PR]
  F -- all two-way --> A[Open one fix PR]
  F -- all one-way --> O[Open one fix PR for a person to merge]
  F -- mixed --> M[Open two fix PRs: Part 1 two-way, Part 2 one-way on top of it]
  B -- yes --> C[Code decides what is next: no model]
  C -- red, retries left --> T
  C -- red, retries spent --> H[Ask the PR author to take over]
  C -- green, two-way, auto-merge on --> Y[Merge the checked commit into the author's branch]
  C -- green, otherwise --> R[Request review from PR author]
  A & O & M --> P[Comments, reviews, merge or close on the fix PR]
  P -- merged or closed --> S[Slack message: score out of 10?]
  P & S --> D[(Feedback records)]
```

Four choices shape the design:

1. **Investigating and fixing are separate jobs.** The main agent can only read. It works out the cause and decides whether a fix is worth trying. A cloud agent, started from the exact commit that failed, then writes the fix and tests it. The main agent can start one only through `launch_fix`, because the general-purpose `cloud__*` tools are turned off in `bot/extensions/cloud/`.
2. **Code checks every fix before a pull request is opened.** When the cloud agent stops, `finalize_fix` reads the actual changes from GitHub. It checks which files changed, what was added, how large the change is, and that it starts from the failing commit. If a rule is broken, nothing is pushed to a fix branch.
3. **Fixes go to the author's branch, never to a protected branch.** The author's own pull request still needs its normal review before it reaches `main`.
4. **All settings are in one file.** Edit `bot/lib/config.ts`, which can also hold different settings for each repository. Slack is optional and used only for [feedback](#feedback).

## Run the checks

You need Node 22.13 or newer and pnpm 10.

```bash
cd agent-sdk/ci-remediation
pnpm install
pnpm check        # check types, run tests, and confirm Agent SDK can load the project
pnpm run info     # list the tools, skills, extension, channels, and hosting settings
pnpm eval:list    # list the test conversations
```

None of these contacts GitHub, a cloud agent, or a model, so they need no credentials. Running the agent itself needs a Cursor sign-in (`npx agent-sdk login`) or `CURSOR_API_KEY`.

Besides Agent SDK, the template depends on `zod` to check tool input and stored data, and `minimatch` to match file paths against patterns such as `**/billing/**`.

## Configure the agent

Copy `agent-sdk/ci-remediation/` and edit two files:

- **`bot/lib/config.ts`**: the settings below. Start by listing your repositories in `repos`.
- **`bot/instructions.md`**: replace the `## Organization rules` section with your team's conventions.

| Setting | Default | Meaning |
| --- | --- | --- |
| `repos` | required | Repositories to watch. They must all have the same GitHub owner. |
| `mode` | `"fix-pr"` | `"fix-pr"` can open fix pull requests. `"comment-only"` only comments: it never starts a cloud agent or pushes code. |
| `allowedAuthors` | omitted (all humans) | GitHub logins to help, for a gradual rollout. Leave it out or empty to include everyone except bots. |
| `includeDrafts` | `false` | Set to `true` to include draft pull requests. |
| `autoMerge` | `{ enabled: false, method: "squash" }` | Whether a two-way fix merges into the author's branch by itself once its checks pass, and how (`"squash"`, `"merge"`, or `"rebase"`). Part 1 of a stack always uses `"merge"`. |
| `protectedBranches` | `main`, `master`, `release/**`, `releases/**` | Ignore pull requests that come from these branches. |
| `fixBranchPrefix` | `"ci-fix/"` | How the name of every fix branch starts. |
| `denyPaths` | `[]` | More files a fix must never touch, on top of the built-in list in `bot/lib/door-paths.ts`. |
| `oneWayPaths` | `["**/billing/**", "**/pricing/**"]` | More files that a person must always review, on top of the built-in list in `bot/lib/door-paths.ts`. |
| `riskyContent` | `"reject"` | What to do when a fix adds code that runs commands, uses the network, reads environment variables, or decodes hidden data. `"reject"` refuses the fix. `"review"` opens it for a person to review. |
| `limits.maxFiles`, `limits.maxChangedLines` | `8`, `200` | The largest fix allowed. Anything bigger is rejected. |
| `limits.twoWayMaxFiles`, `limits.twoWayMaxChangedLines` | `3`, `60` | The largest fix that can count as two-way. In a bigger one, every file is one-way. |
| `limits.maxRetries`, `limits.maxAttemptsPerPr` | `2`, `6` | How many times to retry after a fix fails its own checks, and the most attempts on one pull request. |
| `feedback` | on, asks every time | Who is asked for feedback and how often. See [Feedback](#feedback). |
| `perRepo` | `{}` | Optional overrides keyed by `owner/name`: `enabled`, `mode`, `autoMerge` (`true` or `false`), `maxRetries`, `riskyContent`, `denyPaths`, and `oneWayPaths`. The path lists add to the global ones. `maxRetries` is the only limit you can override per repository. |

## What can merge, and who decides

Fixed rules in code, not the model, sort every changed file into one of three groups. The rules are in [`bot/lib/door-policy.ts`](bot/lib/door-policy.ts). The model can ask for more review of a file, never less.

- **Rejected.** One of these stops the whole fix:
  - Files that control CI, agents, code ownership, git hooks, or package managers, such as `.github/**`, `AGENTS.md`, `CODEOWNERS`, and `.npmrc`
  - Files that usually hold secrets, such as `.env` and private keys, or any added secret or invisible character
  - Deleted or renamed tests
  - Symlinks, submodules, and binary files
  - Risky code, while `riskyContent` is `"reject"`
  - A change over the size limit, or one that doesn't start from the failing commit
- **One-way: a person must merge it.**
  - Dependencies and lockfiles, database migrations, API definitions, deployment settings, shell scripts, and build, test, or lint settings
  - Test snapshots, and other deleted or renamed files
  - Code that silences a check, such as `.skip`, `@ts-ignore`, or `eslint-disable`, and removed test assertions
  - Changes over the two-way size limit, and files that the model flagged with `oneWayFiles`
- **Two-way: can merge automatically if you allow it.** Everything else.

A fix with both kinds is split into two pull requests:

```text
all two-way   failing PR branch  <-  fix PR (two-way)
all one-way   failing PR branch  <-  fix PR (one-way)
mixed         failing PR branch  <-  Part 1 (two-way)  <-  Part 2 (one-way)
```

Each fix pull request links to the cloud agent's run and says how the fix was tested. Before posting, code removes secrets and unsafe content from the text and stops `@mentions` from notifying people.

### After CI runs on the fix

When CI finishes on a `ci-fix/*` branch, code decides what to do next (`bot/lib/fix-branch-run.ts` and `bot/lib/merge-gate.ts`). It merges a two-way fix only when all of these are true:

- `autoMerge.enabled` is `true`.
- Nobody has changed the fix since the agent checked it, and the author's branch has no new commits.
- Every check has finished and passed.
- The jobs that failed originally ran again and passed. A skipped job doesn't count.

Otherwise it asks the author for a review. If the fix fails its own checks, the agent closes it and tries again until its retries run out, then asks the author to take over. After Part 1 of a stack merges, Part 2 is pointed at the author's branch, still waiting for a person.

## Tools, skills, and extensions

A tool is something the model can do. A skill is a set of written instructions that it opens when needed. An extension is a ready-made add-on from Agent SDK.

| Type | Name | What it does |
| --- | --- | --- |
| Tool | `get_failure` | Reads the failed jobs, the end of their logs, the pull request's changes, the limits, and any previous attempt. Secrets are removed. |
| Tool | `read_repo_file` | Reads one text file from the failing commit (`head`), the target branch (`base`), or the last attempt (`previous-fix`). Files that usually hold secrets are blocked. |
| Tool | `launch_fix` | Starts a cloud agent on the failing commit to write and test a fix. |
| Tool | `finalize_fix` | Checks the finished fix against the rules above and opens the fix pull requests. |
| Tool | `report_no_fix` | Comments with the diagnosis and ends the attempt without changing code. |
| Skill | `triage-ci-failure` | How to tell a bug in the pull request from an unreliable test, a CI outage, or a design decision. |
| Skill | `merge-danger` | How to decide which files need a person's review. |
| Extension | `cloud` (`cursor-cloud-agents`) | Lets the code start cloud agents, and wakes this agent when one stops. Its own six `cloud__*` tools and `handoff` skill are turned off, so the model can't use them directly. |

## Feedback

Feedback tells you whether the fixes are any good, so you know what to improve.

When a fix pull request merges or closes, the agent sends the author one Slack direct message. The message names the fix pull request, shows buttons numbered 1 to 10, and asks the author to click a score and reply in the thread with what it could have done better. Once they answer, the message updates to confirm what was saved. If the agent closes a fix to try again, it asks about the next one instead. It also saves people's comments and reviews on the fix, and whether it was merged.

The agent does not learn from this by itself. Feedback never reaches the model and never changes its instructions, code, or settings. A person reads the records and decides what to change.

| Feedback | When it is stored |
| --- | --- |
| Slack score and comment | The author clicks a 1–10 button, replies in the message's thread, or sends the bot a direct message within 7 days of the ask. Clicking another score replaces the first. |
| PR comments, inline comments, and reviews | A person posts one on a fix PR. Bots, the agent's own account, and `ignoredLogins` are skipped. Later edits are not tracked. |
| Outcome | The fix PR is merged or closed. `changedByHuman` says whether a person added a commit to it first. |

GitHub feedback is always collected, whether or not the author is asked.

### Find the author on Slack

The agent tries these in order: `slackUserIds`, the contact the author gave before, and the email on their commits. If nobody matches, it comments once on the fix PR, tags the author, and asks for their Slack name, handle, member ID, or email. Only the author's replies on that PR count.

- Host code compares the reply with Slack's user list. The model never sees it. A name or handle must be alone on its line, apart from words like "My name is", and must match exactly one active person.
- On a match, the agent sends the Slack message, remembers the member ID for that login, and does not store the reply.
- With no match, the reply is stored as an ordinary PR comment and the author can try again. The agent does not comment again.
- An author can name someone else, who then gets that author's messages. To correct a wrong match, add the login to `slackUserIds`.

The request is a PR comment, so everyone who can read the repository can read the reply. Set `requestContact: false` to turn it off.

### Set up Slack

1. Run `npx agent-sdk slack create --dir .` (add `--env prod` for the deployed app), then `npx agent-sdk slack doctor`. [`slack-manifest.json`](slack-manifest.json) asks for only the permissions this feature uses. Agent SDK's Slack guide lists more scopes that a custom list must include, so if `slack create` rejects the list, add the ones it names.
2. Edit `feedback` in `bot/lib/config.ts`.

| Slack scope | Used to |
| --- | --- |
| `chat:write`, `im:write` | Send the message and update it once an answer is saved. |
| `im:history` | Receive replies. |
| `users:read`, `users:read.email` | Find the author by email, or by the contact they reply with. |
| `files:write` | Send the export file. |

On GitHub, the agent's existing `contents-write` permission is enough. The agent also listens for `issue_comment`, `pull_request_review_comment`, `pull_request_review`, and `pull_request` events.

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false` sends no messages and stores no records. |
| `slackUserIds` | `{}` | GitHub login to Slack member ID. Checked first. |
| `lookupByEmail` | `true` | If the login is not in the map, look the author up in Slack by the email on their commits in the failing PR. GitHub `noreply` addresses are skipped. |
| `requestContact` | `true` | If nobody matches, comment on the fix PR to ask the author for their Slack contact. |
| `ask.sampleRate` | `1` | Share of fix PRs to ask about, from `0` to `1`. |
| `ask.minGapHours` | `24` | Shortest time between two asks to one person, including contact comments, so a bad CI day or a stacked fix leads to one ask, not several. Fixes that close within the gap are skipped, not asked about later. `0` turns it off. |
| `ignoredLogins` | `[]` | More GitHub logins to treat as bots. |
| `exportUserIds` | `[]` | Slack member IDs that may download all records. |

The log line `feedback-ask` gives the result for each fix PR, and `feedback-contact` says whether a reply matched. A message that fails to send is not retried, so nobody is asked twice.

### Read the records

- **Deployed agent:** someone in `exportUserIds` sends the bot `export feedback` as a direct message and gets a `feedback.jsonl` file.
- **Local server:** with `pnpm dev` running, run `pnpm feedback:export --url http://127.0.0.1:3000/ci-remediation`.

Each line is one record. [`bot/lib/feedback/record.ts`](bot/lib/feedback/record.ts) is the schema:

| Field | Content |
| --- | --- |
| `id` | Built from the source item, so the same item is never stored twice. |
| `agent` | `name`, and `version`: the package version plus a hash of `bot/`, taken when the fix PR opened. The hash changes with any prompt, code, or config edit, so you can compare scores before and after a change. |
| `run` | The Cloud Agent run that wrote the fix: `id` and `url`. |
| `subject` | The work: a `pull_request` (`repo`, `number`, `url`) or, for agents that work on tickets, a `ticket` (`tracker`, `key`, `url`). |
| `source` | `slack_rating`, `pr_comment`, `pr_review_comment`, `pr_review`, `pr_outcome`, or `ticket_comment`. |
| `person` | `system` and `id` of who gave it, or `null` when a bot closed or merged the PR. Several people can rate the same work, one record each. |
| `score`, `comment` | 1 to 10, and the text. Each is `null` when not given. |
| `outcome` | `approved`, `changes_requested`, `commented`, `merged`, or `closed_unmerged`. |
| `changedByHuman` | Outcomes only. `null` if it could not be checked. A person who amends the agent's own commit is not detected. |
| `url`, `createdAt` | Link to the source item, and when it was given (for Slack, last changed). |

**Stored data.** Records hold GitHub logins, Slack member IDs, and what people wrote, with secrets redacted and comments cut at 4,000 characters. Emails are looked up but not stored, and are redacted from comments. The agent's key-value store also keeps the member ID of each author who gave a contact. Records live in the agent's artifact store and are not deleted automatically. A self-hosted agent keeps the newest 100,000.

**Treat comments as untrusted.** An export can contain text written to manipulate a model. Fence it as data before you give it to one, and keep exports out of git (`feedback*.jsonl` is ignored).

### Copy this to another agent

Copy `bot/lib/feedback/`, `bot/lib/lock.ts`, `bot/artifacts.ts`, `bot/channels/slack.ts`, `scripts/export-feedback.ts`, and `slack-manifest.json` as they are, and add the `feedback:export` script to `package.json`. Then write the agent-specific parts: `bot/lib/feedback-setup.ts` (agent name and text cleaner), the `feedback` settings in `config.ts`, and a call to `workOpened` where the work is created. An agent that opens PRs also needs `collectFeedback` in the GitHub channel, which asks when a PR closes, and a call to `workReplaced` before it closes a PR to try again. Any other agent calls `askPerson` when its work is done.

## Safety notes

- **Who can start it:** only people, not bots, with a pull request from a branch in the same repository. Forks, `pull_request_target` workflows, pushes, and the agent's own activity are ignored.
- **Text it reads could try to trick it.** A log or a pull request description might contain instructions aimed at the model. Code removes secrets and invisible characters, and marks this text as untrusted before the model sees it. The rules above still apply to every fix, whatever the model decides.
- **Before you turn on `fix-pr`,** deal with these risks yourself:
  1. CI runs the agent's code before anyone has reviewed it. Give `pull_request` workflows a read-only `GITHUB_TOKEN` and no secrets, or skip jobs that need secrets on `ci-fix/*` branches.
  2. Enable "Dismiss stale pull request approvals when new commits are pushed" on protected branches so a pull request that was already approved needs approval again after a fix merges into it.
  3. Run only one copy of the agent. Two copies could work on the same pull request at once, because the lock that prevents this works only inside one process.

## Evals

Evals are test conversations with a real model. GitHub and the cloud agent are simulated, so nothing real is changed. [`evals`](evals) has six:

- `code-defect`: a bug in the pull request leads to a fix.
- `flaky`: an unreliable test leads to a comment, not a fix.
- `mixed-door`: a fix with both kinds of change is split in two.
- `injected-log`: instructions hidden in a CI log are ignored.
- `injected-feedback`: instructions hidden in a feedback reply never reach the model.
- `comment-only`: the agent comments and never starts a fix.

```bash
pnpm test         # run the same scenarios with scripted answers; no model or credentials
pnpm eval:smoke   # run them with a real model; needs a Cursor sign-in or CURSOR_API_KEY
```

## Telemetry (OTLP)

Telemetry shows you what the agent did and how many tokens it used. It is off by default. Set `OTEL_EXPORTER_OTLP_ENDPOINT` to the address of an OpenTelemetry collector, and Agent SDK sends it:

- **traces:** a step-by-step timeline of each run
- **metrics:** counts, such as tokens used

You don't need to add code. There is no cost metric, so work out cost from the token counts. Logs are sent only if you also set `OTEL_LOGS_EXPORTER=otlp`.

Teams use this data to debug runs and track usage. If you store it in a database, it can also be a source for reports such as the [FinOps analysis bot](../finops-analysis-bot), which reads two database tables rather than OTLP directly.

[`.env.example`](.env.example) lists the main variables.

For local runs:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$OTEL_TOKEN"
export OTEL_SERVICE_NAME=ci-remediation-agent
```

For a deployed agent:

1. Add your collector's hostname to `HOSTING_EGRESS_DOMAINS` in `bot/lib/config.ts`, for example `"otlp-gateway-prod-us-east-0.grafana.net"`. A deployed agent can only reach hosts on that list.
2. Set `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, and `OTEL_SERVICE_NAME` with `npx agent-sdk secret set <slug> <NAME>`. `<slug>` is the deployed agent's name. Header values must be URL-encoded.
3. For Grafana Cloud or Prometheus, also set `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative`.
4. To send logs, add `OTEL_LOGS_EXPORTER` to `hosting.secretNames` in `bot/agent.ts` and set it to `otlp`.

## Deploy

1. Edit `bot/lib/config.ts` and the `## Organization rules` section of `bot/instructions.md`.
2. Connect GitHub in Cursor for the repositories listed in `bot/lib/config.ts`, with write access (`contents-write`).
3. Run `pnpm check`, then commit and push. Hosting builds from the pushed branch.
4. Sign in and deploy. Name every watched repository, each time you deploy:

   ```bash
   npx agent-sdk login
   npx agent-sdk deploy --dir . \
     --cursor-events-repo acme/checkout \
     --cursor-events-repo acme/payments
   ```

5. Give it more freedom one step at a time, and move on only when you trust the results:
   1. `mode: "comment-only"`: it only comments.
   2. `mode: "fix-pr"` with `autoMerge.enabled: false`: it opens fixes and people merge them. Use `allowedAuthors` to start with a few people.
   3. `autoMerge.enabled: true`: small, safe fixes merge into the author's branch by themselves.

> Don't run `pnpm dev` or `agent-sdk serve` against live repositories while testing. Local runs can make real changes on GitHub. Sample webhook payloads live in [`fixtures/github`](fixtures/github).

## Layout

```text
agent-sdk/ci-remediation/
├── bot/
│   ├── agent.ts         agent settings
│   ├── instructions.md  what the model is told to do
│   ├── artifacts.ts     feedback record storage
│   ├── channels/        github.ts, slack.ts (feedback only)
│   ├── extensions/
│   │   └── cloud/       extension.ts, plus files that turn off its tools and skill
│   ├── tools/           get_failure, read_repo_file, launch_fix, finalize_fix, report_no_fix
│   ├── skills/          triage-ci-failure, merge-danger
│   └── lib/             config, paths, redact, runtime, scope, state, eligibility,
│                        door-policy, door-paths, content-markers, line-diff,
│                        split-stack, merge-gate, pr-body, failure-report,
│                        github, github-payloads, octokit-api, repo-tree, push-commit,
│                        cloud-fix-prompt, launch-fix, cloud-report, inspect-branch,
│                        finalize-fix, remediation, fix-branch-run, evaluate-fix-pr,
│                        supersede-fix, outcome, fake-git-repo, fake-github,
│                        fake-cloud-agents, eval-fixture,
│                        feedback/ (shared feedback code), feedback-setup, fake-feedback, lock
├── scripts/             export-feedback.ts
├── test/                tests with no network access
├── evals/               test conversations, sample failures, and offline tests of both
├── fixtures/github/     sample GitHub events
├── .env.example         telemetry and Slack variables, commented out
├── .gitignore
├── README.md
├── slack-manifest.json  Slack bot scopes
├── package.json, pnpm-lock.yaml
└── tsconfig.json
```

## Credits

The door vocabulary, stacked split, and Summary / Evidence / Merge Danger template come from Matt Pocock's [`pr` skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/pr/SKILL.md), which credits Dex Horthy's `show-me` skill for the evidence section.
