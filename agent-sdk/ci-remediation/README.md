# CI remediation agent

An [Agent SDK](https://cursor.com/docs/agent-sdk) agent that watches pull request CI on your private repositories. When a run fails, the agent triages it, delegates fix writing and local test verification to an isolated **Cursor Cloud Agent VM**, inspects the Cloud Agent's actual git diff through deterministic safety and door gates in host code, and opens a fix pull request **against the failing pull request's branch**. Small, reversible fixes can auto-merge once their PR CI is green; everything else waits for a human.

Everything lives in one standalone agent project:

- [`bot`](bot) holds the agent definition, instructions, GitHub channel, feedback-only Slack channel, mounted Cursor Cloud Agent extension (with raw model-facing tools disabled), 5 gated tools, 2 skills, and all deterministic policy/door/merge gates.
- [`test`](test) holds fast offline unit and end-to-end flow tests against an in-memory GitHub + Cloud Agent runtime.
- [`evals`](evals) holds the two-turn eval suite, fixtures, offline rehearsals, and strict project-load checks.

The door model and the pull request template follow [Matt Pocock's `pr` skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/pr/SKILL.md): a **two-way door** is cheap to reverse, a **one-way door** is not, and a fix that mixes both is split into a stack.

> **Status.** Checked offline via type checks, unit tests, fixture rehearsals, and `agent-sdk validate`. Nothing here has been deployed or run against a live repository. Start in `comment-only` mode, then `fix-pr` with `autoMerge.enabled: false`.

## How it works

```mermaid
flowchart TD
  E[workflow_run completed] --> B{Head branch is ci-fix/*?}
  B -- no --> G{Same-repo failed PR run, eligible?}
  G -- no --> X[Ignore]
  G -- yes --> T[Triage turn: get_failure, read_repo_file]
  T --> N[report_no_fix: sanitized Markdown comment]
  T --> L[launch_fix: Cursor Cloud Agent VM at headSha]
  L --> VM[Cloud Agent edits & verifies tests locally, commits to staging branch]
  VM -- stop webhook wakes session --> F[finalize_fix: deterministic diff & door gates]
  F -- gate violation --> R0[Comment with violations; nothing pushed]
  F -- all two-way --> A[Fix PR onto failing PR branch]
  F -- all one-way --> O[Fix PR onto failing PR branch]
  F -- mixed --> M[Part 1 two-way PR onto failing PR branch, Part 2 one-way stacked on Part 1]
  B -- yes --> C[Host merge gate: no model]
  C -- red, retries left --> T
  C -- red, retries spent --> H[Request review & escalate comment]
  C -- green, two-way, auto-merge on --> Y[Merge classified SHA into failing PR branch]
  C -- green, otherwise --> R[Request review from PR author]
  A & O & M --> P[Comments, reviews, merge or close on the fix PR]
  P -- merged or closed --> S[Slack message: score out of 10?]
  P & S --> D[(Feedback records)]
```

Four design boundaries carry the architecture:

1. **Split triage and execution cleanly.** This agent runs in a read-only local sandbox with no shell or file editing; it triages failures and decides whether to launch a fix. Fix writing and local test/typecheck verification happen inside a **Cursor Cloud Agent VM** (`autoCreatePR: false`, `workOnCurrentBranch: false`) pinned to `headSha`. Raw `cloud__*` tools are disabled via directory overlays under `bot/extensions/cloud/` so the model can only launch and finalize Cloud Agents through `launch_fix` and `finalize_fix`.
2. **Code gates every diff before a PR is opened.** When the Cloud Agent stops, its signed webhook wakes the session and `finalize_fix` compares `headSha...agentBranch` directly via GitHub's API, enforces `mergeBaseSha === headSha`, checks every path/content/size/door rule in code, and pushes clean create-only `ci-fix/*` commits via the Git Data API.
3. **Fixes land on the author's PR branch, never on a protected branch.** Fix PRs target the failing PR's head branch (or Part 1 in a stack). The author's PR still requires normal review before merging into `main`.
4. **One TypeScript config in one repo.** All settings live in `bot/lib/config.ts` (including optional `perRepo` overrides) — no per-repo YAML parsing, no clamping machinery, and no third-party integrations beyond an optional Slack app for [feedback](#feedback).

## Run the checks

Requires Node 22.13+ and pnpm 10.

```bash
cd agent-sdk/ci-remediation
pnpm install
pnpm check        # typecheck, unit + fixture + project-load tests, agent-sdk validate
pnpm run info     # discovered tools, skills, cloud extension, channels, and hosting config
pnpm eval:list    # eval cases
```

None of these calls GitHub, Cursor Cloud Agents, or a model.

## Configure the agent

Copy `agent-sdk/ci-remediation/` and edit two files:

- **`bot/lib/config.ts`** — watched `repos` (must share one GitHub owner), `mode`, `autoMerge`, optional `allowedAuthors` for phased rollouts, `protectedBranches`, `denyPaths`, `oneWayPaths`, `riskyContent`, `limits`, and optional `perRepo` overrides.
- **`bot/instructions.md`** — customize the `## Organization rules` section for your team's conventions.

| Setting | Default | Meaning |
| --- | --- | --- |
| `repos` | required | Repositories watched on the GitHub channel (one owner). |
| `mode` | `"fix-pr"` | `"comment-only"` diagnoses and never launches a Cloud Agent or pushes. |
| `allowedAuthors` | omitted (all humans) | Optional GitHub logins for phased rollouts; omitted or empty allows any non-bot human author on a same-repo PR. |
| `includeDrafts` | `false` | Skip draft PRs unless enabled. |
| `autoMerge` | `{ enabled: false, method: "squash" }` | Whether a green two-way fix auto-merges into the failing PR branch (`"merge"` is always used for Part 1 of a stack so Part 2's diff stays clean). |
| `protectedBranches` | `main`, `master`, `release/**`, `releases/**` | Never remediate PRs whose head branch matches these. |
| `fixBranchPrefix` | `"ci-fix/"` | Prefix of every create-only fix branch. |
| `denyPaths` | `[]` | Extra paths to reject, on top of the built-in cross-ecosystem list in `bot/lib/door-paths.ts`. |
| `oneWayPaths` | `["**/billing/**", "**/pricing/**"]` | Extra paths that always need human review, on top of the built-in cross-ecosystem list in `bot/lib/door-paths.ts`. |
| `riskyContent` | `"reject"` | Reject added lines with process execution, outbound network, env reads, or encoded payloads (`"review"` escalates them to one-way instead). |
| `limits.maxFiles`, `limits.maxChangedLines` | `8`, `200` | Hard caps per fix; larger diffs are rejected. |
| `limits.twoWayMaxFiles`, `limits.twoWayMaxChangedLines` | `3`, `60` | Above these, all files become one-way. |
| `limits.maxRetries`, `limits.maxAttemptsPerPr` | `2`, `6` | Retries per failing commit and total attempts per PR. |
| `feedback` | on, asks every time | Who is asked for feedback and how often. See [Feedback](#feedback). |
| `perRepo` | `{}` | Optional overrides keyed by `owner/name`: `enabled`, `mode`, `autoMerge` (`true` or `false`), `maxRetries`, `riskyContent`, `denyPaths`, and `oneWayPaths`. The path lists add to the global ones. `maxRetries` is the only limit you can override per repository. |

## Doors, stacking, and the merge gate

`finalize_fix` inspects the Cloud Agent's actual git diff and classifies every file deterministically (see [`bot/lib/door-policy.ts`](bot/lib/door-policy.ts)):

- **Rejected outright (nothing pushed):** CI/automation configs (`.github/**`, etc.), agent configs (`.cursor/**`, `AGENTS.md`, etc.), `CODEOWNERS`, git/hook configs, package-manager configs (`.npmrc`, etc.), secret-shaped paths (`.env`, keys, state files), symlinks/submodules/binaries, test deletions or renames, diverged/rebased Cloud Agent branches (`mergeBaseSha !== headSha`), added secrets or invisible/bidi characters, risky constructs (under default `riskyContent: "reject"`), or changes over hard size limits.
- **One-way (always awaits human review):** dependency manifests/lockfiles, migrations/schemas, API specs (`openapi.*`, `.proto`, `.graphql`), infra/deploy configs, shell scripts, build/test/lint configs, snapshots, file deletions/renames, suppression markers (`.skip`, `@ts-ignore`, `eslint-disable`, etc.), removed test assertions, anything over the two-way size caps, and any path escalated via `oneWayFiles`.
- **Two-way:** everything else.

Mixed changes split into a stack:

```text
all two-way   failing PR branch  <-  fix PR (two-way)
all one-way   failing PR branch  <-  fix PR (one-way)
mixed         failing PR branch  <-  Part 1 (two-way)  <-  Part 2 (one-way)
```

PR bodies and comments use readable, sanitized Markdown (secrets, raw HTML, external tracking images, `javascript:` links, HTML section markers, and `@mentions` are scrubbed or defanged) and include a direct link to the Cloud Agent run plus its local verification summary.

The host-side merge gate (`bot/lib/fix-branch-run.ts` + `bot/lib/merge-gate.ts`) runs without a model when CI finishes on a `ci-fix/*` branch. It merges a two-way PR only when `autoMerge.enabled` is true, the fix PR still points at the classified SHA, the failing PR has no unexpected new commits, every check run and commit status is complete and green, and every originally failed job/workflow ran and passed (not skipped). After Part 1 of a stack merges (whether by host code or manually by a human), Part 2 is retargeted to the failing PR branch and the PR author is requested as reviewer.

## Tools, skills, and extensions

| Contribution | Name | Role |
| --- | --- | --- |
| Tool | `get_failure` | Read failed runs/jobs, redacted log tails (with paging), PR diff (excluding secret paths), limits, and previous attempt. |
| Tool | `read_repo_file` | Read one regular UTF-8 file at pinned `head`, `base`, or `previous-fix` commit (blocks secret paths/symlinks). |
| Tool | `launch_fix` | Delegate fix writing + local verification to a Cursor Cloud Agent pinned to `headSha`. |
| Tool | `finalize_fix` | Inspect the finished Cloud Agent's result & git diff, run all deterministic gates, and open fix PR(s). |
| Tool | `report_no_fix` | Post a sanitized Markdown diagnosis comment and close the attempt without launching a Cloud Agent. |
| Skill | `triage-ci-failure` | Structured triage rubric for distinguishing PR bugs from flakes, infra faults, and design decisions. |
| Skill | `merge-danger` | Door classification and `oneWayFiles` judgment guide. |
| Extension | `cloud` (`cursor-cloud-agents`) | Provides `launchCloudAgent` / `getCloudAgent` plus the signed stop-watch webhook channel (`cloud__cursor-cloud-agents`) and wake reminder (`cloud__cloud-agent-stop-watch`). All 6 raw `cloud__*` tools and the generic `handoff` skill are disabled. |

## Feedback

When a fix PR merges or closes, the agent sends the failing PR's author one Slack message that asks for a score out of 10 and what it could have done better. If the agent closes a fix PR to try again, it asks about the next one instead. It also stores what people say and do on the fix PR. Use the records to decide what to improve: a person makes every change. Feedback never reaches the model and never changes prompts, code, or config.

| Feedback | When it is stored |
| --- | --- |
| Slack score and comment | The author picks a score, replies in the message's thread, or sends the bot a direct message within 7 days of the ask. Another score replaces the first. |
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

1. Run `agent-sdk slack create --dir .` (add `--env prod` for the deployed app), then `agent-sdk slack doctor`. [`slack-manifest.json`](slack-manifest.json) limits the app to the bot scopes this feature uses.
2. Edit `feedback` in `bot/lib/config.ts`.

| Slack scope | Used to |
| --- | --- |
| `chat:write`, `im:write` | Send the message and update it once an answer is saved. |
| `im:history` | Receive replies. |
| `users:read`, `users:read.email` | Find the author by email, or by the contact they reply with. |
| `files:write` | Send the export file. |

On GitHub, the existing `contents-write` permission is enough, including for the contact comment. The channel also subscribes to `issue_comment`, `pull_request_review_comment`, `pull_request_review`, and `pull_request` events.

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

- Only same-repo `pull_request` workflow runs authored and triggered by non-bot humans are eligible; forks, `pull_request_target`, pushes, bots, and self-triggered runs are ignored.
- All logs, PR text, and file contents are stripped of unsafe/invisible chars, secret-redacted, and wrapped in per-call nonce-fenced `<<<UNTRUSTED ...>>>` markers.
- **Residual risks to plan for before enabling `fix-pr`:**
  1. Give `pull_request` CI workflows a read-only `GITHUB_TOKEN` and no secrets (or skip secret-bearing jobs on `ci-fix/*` branches).
  2. Enable "Dismiss stale pull request approvals when new commits are pushed" on protected branches so an auto-merged fix on an already-approved PR still requires re-approval.
  3. Run a single writer instance: KV state is serialized with an in-process per-PR lock and create-only fix branches.

## Evals

[`evals`](evals) covers 6 scenarios (`code-defect`, `flaky`, `mixed-door`, `injected-log`, `injected-feedback`, and `comment-only`) across both triage and Cloud Agent stop-wake finalization, all offline against in-memory GitHub + Cloud Agent fakes:

```bash
pnpm test         # unit tests + offline reference rehearsals + strict project-load test
pnpm eval:smoke   # run evals against a real model (requires Cursor credentials)
```

## Telemetry (OTLP)

Set `OTEL_EXPORTER_OTLP_ENDPOINT`, and Agent SDK automatically sends traces of each run and token usage metrics to that OpenTelemetry endpoint. You don't need to add any code. While the variable is unset, nothing is exported.

The data is mainly for observability and downstream analysis, such as following what a run did or estimating cost from token usage. Once your collector stores it somewhere queryable, it can also feed other agents, such as a FinOps analysis agent that reports on daily spend.

[`.env.example`](.env.example) lists the variables. To export logs too, also set `OTEL_LOGS_EXPORTER=otlp`.

For local runs:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$OTEL_TOKEN"
export OTEL_SERVICE_NAME=ci-remediation-agent
```

For hosted deployments:

1. Add your collector hostname to `HOSTING_EGRESS_DOMAINS` in `bot/lib/config.ts` (for example, `"otlp-gateway-prod-us-east-0.grafana.net"`).
2. Set the declared secrets (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME`) with `npx agent-sdk secret set <slug> <NAME>`. Header values must be URL-encoded.
3. For backends that require cumulative metrics (such as Grafana Cloud), also set `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative`. It is already declared in `bot/agent.ts`.
4. To export logs, add `OTEL_LOGS_EXPORTER` to `hosting.secretNames` in `bot/agent.ts` and set it to `otlp`.

## Deploy

1. Edit `bot/lib/config.ts` and the `## Organization rules` section of `bot/instructions.md`.
2. Connect GitHub in Cursor for the repos listed in `bot/lib/config.ts` (`contents-write` permission).
3. Validate and deploy (pass every watched repository):

   ```bash
   pnpm check
   agent-sdk deploy --dir . \
     --cursor-events-repo acme/checkout \
     --cursor-events-repo acme/payments
   ```

4. Roll out incrementally: `mode: "comment-only"` -> `mode: "fix-pr"` with `autoMerge.enabled: false` (optionally scoped via `allowedAuthors`) -> `autoMerge.enabled: true`.

> Avoid running `agent-sdk dev` or `agent-sdk serve` against live repositories while testing locally: local runs use your personal `gh` credentials and will make real GitHub writes. Sample webhook payloads live in [`fixtures/github`](fixtures/github).

## Layout

```text
agent-sdk/ci-remediation/
├── bot/
│   ├── agent.ts, instructions.md
│   ├── artifacts.ts     feedback record storage
│   ├── channels/        github.ts, slack.ts (feedback only)
│   ├── extensions/
│   │   └── cloud/       extension.ts + disabled raw tools/ & skills/handoff.ts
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
├── test/                offline unit and end-to-end flow tests
├── evals/               two-turn eval cases, fixtures, offline rehearsals, project-load test
├── fixtures/github/     sample GitHub webhook payloads
├── .env.example         OTLP and Slack environment variables, commented out
├── .gitignore
├── README.md
├── slack-manifest.json  Slack bot scopes
├── package.json, pnpm-lock.yaml
└── tsconfig.json
```

## Credits

The door vocabulary, stacked split, and Summary / Evidence / Merge Danger template come from Matt Pocock's [`pr` skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/pr/SKILL.md), which credits Dex Horthy's `show-me` skill for the evidence section.
