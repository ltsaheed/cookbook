# SonarQube fix agent

SonarQube Cloud scans code for bugs, security problems, and code that is hard to maintain. After code is merged, this [Agent SDK](https://cursor.com/docs/agent-sdk) agent finds the SonarQube issues that the merge introduced, fixes them, and opens one pull request for a person to review.

## Why it exists

SonarQube reports problems, but someone still has to fix them. After a merge the author has usually moved on, so new issues join a backlog that nobody owns, and they get harder to fix as people forget the code.

This agent deals with them while the change is still fresh. It works only on issues related to the latest merge, so its pull requests stay small and don't turn into a clean-up of old code.

## What it is used for

- **Fixing new issues after each merge,** without anyone having to pick up a ticket.
- **Keeping the backlog from growing,** while the team decides separately what to do about older issues.
- **Giving the right person the review:** by default it asks the author of the merged change.

It helps developers who would otherwise return to finished work, and the tech leads responsible for code quality.

**What you get:** one pull request that lists each issue it fixed, each one it left alone, and the checks it ran. If nothing needs fixing, it opens nothing.

**What it changes on GitHub:** it pushes one new branch per build, named `cursor-sonar/gha-build-<build id>-<commit>`, and opens one pull request into the default branch. It can also request a review and, if you turn it on, comment on the merged pull request. It is told never to push to your default branch, force-push, or merge.

## When it runs

When a GitHub Actions workflow finishes, whether it passed or failed, and the code it built is already on the repository's default branch.

It does not run for pull request builds, merge queue builds, tags, forks, cancelled or skipped builds, or branches made by this and related automations.

It supports SonarQube Cloud, GitHub Actions, and GitHub.

## How it works

```mermaid
flowchart TD
  E[GitHub Actions workflow finishes] --> D{Watched repo, not a pull request build,<br/>not cancelled or skipped, not an automation branch?}
  D -- no --> X[Ignore]
  D -- yes --> W{Default branch watched?}
  W -- no --> X
  W -- yes --> A{Same repo, and commit already<br/>on the default branch?}
  A -- no --> X
  A -- yes --> T{Build of a tag?}
  T -- yes --> X
  T -- no --> O[Start a cloud agent on that commit]
  O --> S[Read the SonarQube issues and the merged pull request]
  S --> F{Issues related to this merge,<br/>at or above the chosen severity?}
  F -- no --> R0[Write a summary; open nothing]
  F -- yes --> P[Check for an existing fix, make the changes, run the repo's checks]
  P --> PR[Push a cursor-sonar/* branch and open one pull request]
```

Four choices shape the design:

1. **Code decides whether to start.** `bot/channels/github.ts` filters out unsuitable builds before any model runs. If a tag and a branch share a name, the build counts as a branch build and does run.
2. **SonarQube is read-only.** The agent gets five SonarQube tools, listed in `bot/mcp-connections/sonar.ts`, and none of them can change anything.
3. **It fixes new issues, not old ones.** It stays within a severity level and a size limit, and checks for an existing `cursor-sonar/*` pull request first.
4. **Fixes happen on a separate machine.** Each run uses a Cursor cloud agent: a temporary virtual machine with a checkout of the analyzed commit.

## Run the checks

You need Node 22.13 or newer and pnpm 10.

```bash
cd agent-sdk/sonar-fix
pnpm install
pnpm check        # check types, run tests, and confirm Agent SDK can load the project
pnpm run info     # list the connections, channels, and hosting settings
pnpm eval:list    # list the test conversations
```

None of these contacts GitHub, SonarQube Cloud, or a model, so they need no credentials.

## Configure the agent

Edit three files before you deploy:

- **`bot/lib/repos.ts`**: replace `"owner/repo"` with the repositories to watch. They must all have the same GitHub owner.
- **`bot/lib/config.ts`**: change the settings below.
- **`bot/instructions.md`**: change how fixes are made and how pull requests are written.

| Setting | Default | Meaning |
| --- | --- | --- |
| `REPOS` | `["owner/repo"]` | Repositories to watch. Set in `bot/lib/repos.ts`. |
| `SEVERITY_FLOOR` | `"major"` | The lowest severity to fix: `"blocker"`, `"critical"`, or `"major"`. |
| `WATCHED_BRANCHES` | `["none"]` | Leave as `"none"` to watch the default branch. Only code on the default branch can start a fix, so a list that leaves it out turns the agent off. |
| `SIZE_CAP` | `"large"` | The size to aim for: `"small"` (5 files, 150 lines), `"medium"` (10 files, 250 lines), or `"large"` (15 files, 400 lines). |
| `SKIP_STALE_DEFAULT_BRANCH` | `true` | Do nothing if most recent pull requests merge into another branch, such as `develop`, instead of the default one. |
| `CHANGED_FILES_ONLY` | `false` | Fix issues only in files that the merged pull request changed. |
| `MATCH_PRIOR_PRS` | `true` | Copy the title, description, and commit style of recent pull requests. |
| `ALWAYS_DRAFT` | `false` | Always open the pull request as a draft. When `false`, it is a draft only if the agent couldn't verify the fix. |
| `LINK_WORK_ITEMS` | `true` | Mention the merged pull request's issues as `Refs #<number>`. |
| `REQUEST_AUTHOR_REVIEW` | `true` | Ask the author of the merged pull request to review. |
| `MERGED_PR_COMMENT` | `false` | Comment on the merged pull request with a link to the fix. |

## Safety

Enforced by code and permissions:

- The agent can use only the five read-only SonarQube tools in `bot/mcp-connections/sonar.ts`. If your connection offers none of them, the run fails.
- A run starts only if the build came from the repository itself, not a fork, and its commit is already on the default branch.

Requested in the instructions, which the model could get wrong:

- Push only the `cursor-sonar/...` branch. Never push to the default branch, force-push, or merge.
- Open at most one pull request per build and per commit.
- Never silence issues in bulk with `NOSONAR`, delete tests, or bypass CI or SonarQube.

**Protect your default branch.** The agent has permission to write to the watched repositories (`contents-write`), and GitHub does not limit that permission to the fix branch. Keep branch protection on, and review its pull requests like any others.

## Telemetry (OTLP)

Telemetry shows you what the agent did and how many tokens it used. It is off by default. Set `OTEL_EXPORTER_OTLP_ENDPOINT` to the address of an OpenTelemetry collector, and Agent SDK sends it:

- **traces:** a step-by-step timeline of each run
- **metrics:** counts, such as tokens used

You don't need to add code. There is no cost metric, so work out cost from the token counts. Logs are sent only if you also set `OTEL_LOGS_EXPORTER=otlp`.

Teams use this data to debug runs and track usage in tools such as Grafana. If you store it in a database, it can also be a source for reports such as the [FinOps analysis bot](../finops-analysis-bot), which reads two database tables rather than OTLP directly.

For local runs:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$OTEL_TOKEN"
export OTEL_SERVICE_NAME=sonar-fix-agent
```

For a deployed agent:

1. Add your collector's hostname to `hosting.egressDomains` in `bot/agent.ts`, for example `"otlp-gateway-prod-us-east-0.grafana.net"`. A deployed agent can only reach hosts on that list.
2. Set `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, and `OTEL_SERVICE_NAME` with `npx agent-sdk secret set <slug> <NAME>`. `<slug>` is the deployed agent's name. Header values must be URL-encoded.
3. For Grafana Cloud or Prometheus, also set `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative`.
4. To send logs, add `OTEL_LOGS_EXPORTER` to `hosting.secretNames` in `bot/agent.ts` and set it to `otlp`.

To help you filter, each run's traces and logs carry `sonar.repo`, `sonar.branch`, `sonar.build_id`, and `sonar.conclusion`. Metrics carry only `sonar.conclusion`. [`.env.example`](.env.example) lists the variables.

## Evals

Evals are test conversations with a real model. [`evals`](evals) has two: `no-build` checks how the agent replies when no build is given, and `no-issues` checks that it reports nothing to fix when SonarQube finds nothing.

```bash
pnpm eval:list    # list them; no credentials needed
pnpm eval:smoke   # run them; needs a Cursor sign-in or CURSOR_API_KEY
```

## Deploy

1. Edit `bot/lib/repos.ts`, `bot/lib/config.ts`, and `bot/instructions.md`.
2. Connect GitHub in Cursor for the repositories to watch, with write access (`contents-write`). Build events arrive through this connection, so you don't need to create a GitHub webhook.
3. Connect SonarQube in Cursor to SonarQube Cloud, with your organization key and a token that can browse your projects.
4. Run `pnpm check`, then commit and push. Hosting builds from the pushed branch.
5. Sign in and deploy. Name every repository from `REPOS`, each time you deploy:

   ```bash
   npx agent-sdk login
   npx agent-sdk deploy --dir . \
     --cursor-events-repo owner/repo
   ```

The agent then listens for builds on Cursor hosting. To run it on your own machine instead, use `pnpm dev`. It still pushes branches and opens pull requests, so try it on a test repository.

## Layout

```text
agent-sdk/sonar-fix/
├── bot/
│   ├── agent.ts           agent settings
│   ├── instructions.md    what the model is told to do
│   ├── channels/          github.ts (receives finished builds)
│   ├── mcp-connections/   sonar.ts (read-only SonarQube connection)
│   └── lib/               config.ts, repos.ts, run.ts (decides which builds count)
├── test/                  sonar-fix.test.ts (tests with no network access)
├── evals/                 evals.config.ts, fix.eval.ts
├── .env.example           telemetry variables
├── .gitignore
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
└── README.md
```
