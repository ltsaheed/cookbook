# SonarQube fix agent

An [Agent SDK](https://cursor.com/docs/agent-sdk) agent that watches GitHub Actions `workflow_run` completions on your repositories. When a build completes on the default branch, the agent finds the SonarQube Cloud issues that the merge introduced, fixes them in an isolated **Cursor Cloud Agent VM**, and opens one combined pull request for a person to review.

Everything lives in one standalone agent project:

- [`bot`](bot) holds the agent definition, instructions, GitHub `workflow_run` channel, SonarQube Cloud MCP connection, and deterministic run/write-approval/telemetry helpers.
- [`test`](test) holds fast offline unit tests covering config, repo matching, workflow-run filtering, write approval, tag detection, and OTLP telemetry attributes.
- [`evals`](evals) holds the smoke eval suite for verifying no-build and no-issues behavior.

**What it writes:** one branch per build, named `cursor-sonar/gha-build-<build id>-<commit>`, and one pull request from it into the branch that was built. Optionally a reviewer request for the merged change's author and a comment on the merged pull request. It never pushes to the target branch directly, never force-pushes, and never merges.

Supported: SonarQube Cloud, GitHub Actions, and GitHub.

## How it works

```mermaid
flowchart TD
  E[workflow_run completed] --> D{Watched repo, non-PR event,<br/>not cancelled/skipped, not automation branch?}
  D -- no --> X[Ignore]
  D -- yes --> W{Default branch watched?}
  W -- no --> X
  W -- yes --> A{Same-repo commit identical<br/>or behind default branch?}
  A -- no --> X
  A -- yes --> T{Bare tag ref only?}
  T -- yes --> X
  T -- no --> O[Record OTLP telemetry & launch Cloud Agent VM at head SHA]
  O --> S[Read SonarQube Cloud issues via MCP & inspect merged PR]
  S --> F{Related issues at/above<br/>severity floor?}
  F -- no --> R0[Read-only summary; open nothing]
  F -- yes --> P[Deduplicate, fix within size cap, verify locally]
  P --> PR[Push cursor-sonar/* branch & open combined PR into target branch]
```

Key design boundaries:

1. **Host-side trigger & write-approval gates.** Before starting a Cloud Agent session, `bot/channels/github.ts` filters out `pull_request`, `pull_request_target`, and `merge_group` events, `gh-readonly-queue/*` branches, cancelled/skipped runs, automation branches (`cursor-sonar/`, `cursor/ci-fix/`, `cursor/build/`), forks, commits not yet on the default branch, and tag builds (a name that is both a tag and a branch counts as a branch build and does run).
2. **Scoped SonarQube Cloud MCP reads.** Sonar access is restricted to 5 read-only tools in `bot/mcp-connections/sonar.ts` (`list_organizations`, `search_my_sonarqube_projects`, `list_branches`, `search_sonar_issues_in_projects`, `show_rule`).
3. **Merge-scoped remediation, not old debt.** The agent focuses on issues introduced by the merged commit within the configured severity floor and size cap, deduplicating against existing `cursor-sonar/*` PRs.
4. **Isolated Cloud Agent execution.** Fixes and local verification run on a Cursor Cloud Agent VM (`autoCreatePR: false`) pinned to the analyzed commit SHA.
5. **One fix per build.** Before starting, the agent saves the build ID and attempt number. If GitHub sends the same event again, no second fix starts. Re-running the build in GitHub Actions counts as a new attempt.

## Run the checks

Requires Node 22.13+ and pnpm 10.

```bash
cd agent-sdk/sonar-fix
pnpm install
pnpm check        # typecheck, unit tests, agent-sdk validate
pnpm run info     # discovered connections, channels, and hosting config
pnpm eval:list    # eval cases
```

None of these calls GitHub, SonarQube Cloud, or a model.

## Configure the agent

By default, this agent watches `owner/repo`. Edit three files before deploying:

- **`bot/lib/repos.ts`** — replace `"owner/repo"` with your watched GitHub repository (or repositories under the same owner).
- **`bot/lib/config.ts`** — severity floor, watched branches, size cap, and workflow flags.
- **`bot/instructions.md`** — customize remediation rules, PR formatting, and guardrails.

| Setting | Default | Meaning |
| --- | --- | --- |
| `REPOS` | `["owner/repo"]` | Repositories watched on the GitHub channel (one owner). |
| `SEVERITY_FLOOR` | `"major"` | Lowest Sonar severity to fix: `"blocker"`, `"critical"`, or `"major"`. |
| `WATCHED_BRANCHES` | `["none"]` | Watched branches (`"none"` watches the repository's default branch). |
| `SIZE_CAP` | `"large"` | Cap per fix: `"small"` (5 files / 150 lines), `"medium"` (10 / 250), or `"large"` (15 / 400). |
| `SKIP_STALE_DEFAULT_BRANCH` | `true` | Skip default-branch builds when recent merges target another integration branch. |
| `CHANGED_FILES_ONLY` | `false` | Restrict fixes strictly to files touched by the merged PR. |
| `MATCH_PRIOR_PRS` | `true` | Mirror title, description, and commit style of recent merged PRs. |
| `ALWAYS_DRAFT` | `false` | Always open the fix PR as a draft (also opened as draft when verification is incomplete). |
| `LINK_WORK_ITEMS` | `true` | Reference the merged PR's issues as `Refs #<number>`. |
| `REQUEST_AUTHOR_REVIEW` | `true` | Request review from the merged PR's author. |
| `MERGED_PR_COMMENT` | `false` | Post a comment on the merged PR with the fix link and Sonar issue keys. |

## Safety

Enforced by code and credentials:

- Sonar access is limited to the 5 read tools listed in `bot/mcp-connections/sonar.ts`. If your connection offers none of them, the turn fails.
- A run starts only when the build ran on the repository itself (not a fork) and its commit is already on the default branch, identical to it or behind it. The channel code checks this before a run starts.
- The GitHub connection has `contents-write` access to the watched repositories. Inside a run, that token can push branches, so a push from the checkout's `git` or `gh` is not technically limited to the fix branch.

By instruction:

- Push only the `cursor-sonar/...` fix branch, never push to the target or default branch, never force-push, and never merge.
- Open at most one pull request per build and per commit.
- Never add blanket `NOSONAR` markers, delete tests, or bypass CI or Sonar.

Review pull requests from this agent like any other change, and keep branch protection on the branches it targets.

## Feedback

After each fix, the agent asks one person in Slack how good it was. It also saves what people say about the fix on GitHub. This tells you what to improve.

The agent does not learn from this by itself. Feedback never reaches the model, and it never changes the agent's instructions, code, or settings. A person reads it and decides what to change.

### Who gets asked, and when

The agent asks the author of the merged pull request that led to the fix. It asks when the fix pull request is merged, or closed without merging. It sends nothing when the fix opens.

Nobody is asked if the agent can't find that author, or if the author is a bot.

One person gets at most one request every 24 hours. If a second fix closes within that time, the agent skips it and does not ask about it later. It never asks twice about the same fix.

### What the message shows

The message comes as a Slack direct message. It contains:

- a link to the fix pull request, and whether it was merged or closed
- a link to the author's own pull request
- the SonarQube issues that the fix addressed: the rule, how severe it is, and the file and line
- ten buttons, numbered 1 to 10

Each rule links to its issue in SonarQube Cloud when the agent knows the issue's ID. The message lists up to 10 issues and says how many more there are.

The issue list comes from a hidden note that the agent writes in the pull request description. If the note is missing or damaged, the message says that it could not read the list.

### How to answer

1. Click a number from 1 to 10. Click another number to change your score.
2. Reply in the message's thread to say what could have been better. You can reply more than once.

You can do either one, or both. The message updates to show that your answer was saved. A direct message to the bot outside the thread also counts, for 7 days after it asked.

### What is collected without asking

The agent also saves these from each fix pull request:

- comments, including comments on a line of code
- reviews, such as an approval or a request for changes
- whether it was merged or closed, and whether a person added a commit first

It skips bots and its own account. It does this even when nobody is asked.

It can only follow fix pull requests that open after you deploy this feature.

### How it finds the author in Slack

The agent tries these in order:

1. The `slackUserIds` list in the settings, which matches GitHub names to Slack member IDs.
2. The Slack contact the author gave earlier.
3. The email address on the author's commits in the merged pull request.

If none of these works, the agent comments once on the fix pull request. It asks the author to reply with their Slack name, handle, member ID, or email. When the reply matches exactly one person, that person gets the Slack message. Anyone who can read the repository can read the reply. Set `requestContact` to `false` to turn this off.

### Where feedback is stored, and how to export it

Feedback is stored with the agent, in Agent SDK's artifact store. It is not deleted automatically, but an agent on your own machine keeps only the newest 100,000 records.

You can export it as a file with one record per line:

- **Deployed agent:** send the bot the direct message `export feedback`. It replies with a file named `feedback.jsonl`. Only people listed in `exportUserIds` can do this, and the list starts empty.
- **Agent on your own machine:** while `pnpm dev` is running, run `pnpm feedback:export --url http://127.0.0.1:3000/sonar-fix`.

Each record says which pull request it is about, which build led to the fix, who gave the feedback, and what they said. It also names the version of the agent, so you can compare scores before and after a change. [`bot/lib/feedback/record.ts`](bot/lib/feedback/record.ts) lists every field and uses the `zod` package to check them.

Records contain GitHub names, Slack member IDs, and people's comments. Known kinds of passwords and keys, and email addresses, are removed from comments first. Comments can contain anything a person typed, so don't let another AI tool treat them as instructions.

### Set up Slack

1. Run `npx agent-sdk slack create --dir .` and follow the steps in the browser. Add `--env prod` for the deployed agent.
2. Run `npx agent-sdk slack doctor` to check the connection.
3. Change the `FEEDBACK` settings in `bot/lib/config.ts` if you need to.

Without Slack, the agent still fixes issues and saves GitHub feedback. It asks nobody.

[`slack-manifest.json`](slack-manifest.json) lists the Slack permissions the app requests:

| Permission | Why it is needed |
| --- | --- |
| `chat:write`, `im:write` | Send the message, and update it after an answer. |
| `im:history` | Receive replies. |
| `users:read`, `users:read.email` | Find the author in Slack. |
| `files:write` | Send the export file. |
| `app_mentions:read`, `assistant:write`, `channels:history`, `groups:history`, `reactions:read` | Agent SDK requires these for every Slack app. This feature does not use them. |

On GitHub, the access the agent already has is enough. If you send GitHub events through your own webhook, add these four: **Issue comments**, **Pull request review comments**, **Pull request reviews**, and **Pull requests**.

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Set to `false` to ask nobody and save nothing. |
| `slackUserIds` | `{}` | GitHub names and their Slack member IDs. |
| `lookupByEmail` | `true` | Look for the author in Slack by commit email. |
| `requestContact` | `true` | Ask on the pull request when the author can't be found in Slack. |
| `ask.sampleRate` | `1` | The share of fixes to ask about, from `0` (none) to `1` (all). |
| `ask.minGapHours` | `24` | The fewest hours between two requests to one person. `0` turns the limit off. |
| `ignoredLogins` | `["cursoragent"]` | More GitHub names to treat as bots. Cursor cloud agents commit as `cursoragent`. |
| `exportUserIds` | `[]` | Slack member IDs of the people who can export feedback. |

## Telemetry (OTLP)

Telemetry works automatically once you point it at an OpenTelemetry endpoint. The Agent SDK sends traces (how each run unfolds) and token-usage metrics to any OpenTelemetry-compatible collector as soon as `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and stays off entirely when that variable is unset. There is no cost metric — cost is estimated downstream from token usage. Logs are only exported when `OTEL_LOGS_EXPORTER=otlp` is also set. The exported data is primarily for downstream analysis and observability — for example, tracking usage in Grafana — and for feeding other agents that consume it, such as the FinOps analysis agent.

With `OTEL_EXPORTER_OTLP_ENDPOINT` set (see `.env.example`), traces and token-usage metrics export over OTLP; logs export only with `OTEL_LOGS_EXPORTER=otlp` as well. When `OTEL_EXPORTER_OTLP_ENDPOINT` is unset, export stays off.

For local runs:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$OTEL_TOKEN"
export OTEL_SERVICE_NAME=sonar-fix-agent
```

For hosted deployments (`npx agent-sdk deploy`):

1. Add your collector hostname to `hosting.egressDomains` in `bot/agent.ts` (for example, `"otlp-gateway-prod-us-east-0.grafana.net"`).
2. Set the declared secrets (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME`) with `npx agent-sdk secret set <slug> <NAME>`. Header values must be URL-encoded.
3. For backends that require cumulative metrics (such as Grafana Cloud), also set `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative`.

The GitHub channel sets trace and log attributes (`sonar.repo`, `sonar.branch`, `sonar.build_id`, `sonar.conclusion`) and a metric attribute (`sonar.conclusion`) for each accepted workflow run; logs are exported only when `OTEL_LOGS_EXPORTER=otlp` is set.

## Evals

[`evals`](evals) covers two smoke cases (`no-build` and `no-issues`):

```bash
pnpm eval:list    # list eval cases offline
pnpm eval:smoke   # run smoke evals against a real model (requires Cursor credentials)
```

## Deploy

1. Edit `bot/lib/repos.ts`, `bot/lib/config.ts`, and `bot/instructions.md`.
2. Connect GitHub in Cursor for the repositories to watch (`contents-write` permission) and configure a GitHub repository or organization webhook for **Workflow runs**.
3. Connect SonarQube in Cursor to SonarQube Cloud, with your organization key and a token that can browse the projects your workflows analyze.
4. Sign in to Cursor (`npx agent-sdk login` or set `CURSOR_API_KEY`), run `pnpm check`, commit and push your changes before deploying, and deploy:

   ```bash
   pnpm check
   pnpm dev                  # run server locally
   npx agent-sdk deploy --dir .
   ```

The agent's server runs on your machine under `pnpm dev`, or on Cursor hosting after `npx agent-sdk deploy --dir .`. The fixes run on a Cursor cloud VM: a checkout of the repository at the analyzed commit.

## Layout

```text
agent-sdk/sonar-fix/
├── bot/
│   ├── agent.ts, instructions.md
│   ├── channels/          github.ts
│   ├── mcp-connections/   sonar.ts
│   └── lib/               config.ts, repos.ts, run.ts
├── test/                  sonar-fix.test.ts (offline unit & telemetry tests)
├── evals/                 evals.config.ts, fix.eval.ts
├── .env.example           OTLP environment variable template
├── .gitignore
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
└── README.md
```
