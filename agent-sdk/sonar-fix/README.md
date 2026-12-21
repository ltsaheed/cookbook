# SonarQube fix

After a GitHub Actions build completes on a branch, this agent finds the SonarQube Cloud issues that the merge introduced, fixes them, and opens one combined pull request for a person to review.

**What it writes:** one branch per build, named `cursor-sonar/gha-build-<build id>-<commit>`, and one pull request from it into the branch that was built. Optionally a reviewer request for the merged change's author and a comment on the merged pull request. It never pushes to the target branch directly, never force-pushes, and never merges.

Supported: SonarQube Cloud, GitHub Actions, and GitHub.

By default, this agent watches `owner/repo`. Replace `"owner/repo"` in `bot/lib/repos.ts` with your GitHub repository (or repositories under the same owner) before deploying.

## Setup

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Connect GitHub in Cursor for the repositories to watch, with permission to read and write repository contents and open pull requests, and configure a GitHub repository or organization webhook for **Workflow runs**.
3. Connect SonarQube in Cursor to SonarQube Cloud, with your organization key and a token that can browse the projects your workflows analyze.
4. Sign this machine in to Cursor and start the agent:

   ```bash
   npx agent-sdk login
   pnpm dev
   ```

   Instead of signing in, you can set `CURSOR_API_KEY`.

## Trigger behavior

The agent starts when a GitHub Actions `workflow_run` completes on the default branch. These builds never start a run:

- builds for `pull_request`, `pull_request_target`, and `merge_group` events
- branches that start with `gh-readonly-queue/`
- cancelled and skipped runs
- tag builds (a name that is both a tag and a branch counts as a branch build and does run)
- branches that start with `cursor-sonar/`, `cursor/ci-fix/`, or `cursor/build/`

## Permissions

Enforced by code and credentials:

- Sonar access is limited to the tools listed in `bot/mcp-connections/sonar.ts`: `list_organizations`, `search_my_sonarqube_projects`, `list_branches`, `search_sonar_issues_in_projects`, and `show_rule`. If your connection offers none of them, the turn fails.
- A run starts only when the build ran on the repository itself (not a fork) and its commit is already on the default branch, identical to it or behind it. The channel code checks this before a run starts.
- The GitHub connection has `contents-write` access to the watched repositories. Inside a run, that token can push branches, so a push from the checkout's `git` or `gh` is not technically limited to the fix branch.

By instruction:

- Push only the `cursor-sonar/...` fix branch, never push to the target or default branch, never force-push, and never merge.
- Open at most one pull request per build and per commit.
- Never add blanket `NOSONAR` markers, delete tests, or bypass CI or Sonar.

Review pull requests from this agent like any other change, and keep branch protection on the branches it targets.

## Telemetry (OTLP)

Agent SDK exports OpenTelemetry traces, metrics, and logs over OTLP when standard `OTEL_*` environment variables are configured (see `.env.example`). When `OTEL_EXPORTER_OTLP_ENDPOINT` is unset, export stays off.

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

The GitHub channel tags each accepted workflow run with `sonar.repo`, `sonar.branch`, `sonar.build_id`, and `sonar.conclusion` on traces and logs, and `sonar.conclusion` on metrics.

## Hosting

The agent's server runs on your machine under `pnpm dev`, or on Cursor hosting after `npx agent-sdk deploy`. The fixes run on a Cursor cloud VM: a checkout of the repository at the analyzed commit.

## Files to edit

- `bot/lib/repos.ts`: watched repositories (`owner/repo`)
- `bot/lib/config.ts`: severity floor (`major`), watched branches (`none` for default branch), size cap (`large`: 15 files / 400 lines), and workflow flags
- `bot/instructions.md`: what to fix and when to open nothing
- `evals/fix.eval.ts`: smoke cases; run them with `npx agent-sdk eval`

## Checks

```bash
pnpm check
```

Runs `pnpm typecheck`, `pnpm test`, and `pnpm validate`.
