# Agent SDK coding standards

Every directory under `agent-sdk/` other than this file, `README.md`, and `.cursor/` is one copyable [`@grok/agent-sdk`](https://cursor.com/docs/agent-sdk) project. Path is identity: Agent SDK loads a file because of the folder it sits in. These standards keep that layout stable so `agent-sdk validate` and Bugbot agree on what an example is.

From the cookbook root, start a new example with the scaffolder, then edit it:

```bash
npx --yes "@grok/agent-sdk@0.7.4" init ./agent-sdk/<slug> --json
```

Named starters (`security-reviewer`, `thermo-review`, `thermo-quality-review`, `triage-linear`, `triage-jira`, `agentic-owners`, and the other `--template` ids) are valid when the example is that template. The layout below still applies. Run the CLI with Node. Bun corrupts harness tool-result streams.

## Section root

`agent-sdk/` is the cookbook section, not an agent.

| Path | Role |
| --- | --- |
| `README.md` | Index of examples |
| `CODING-STANDARDS.md` | This contract |
| `.cursor/BUGBOT.md` | Review rules for changes under this section |
| `<slug>/` | One agent project |

A slug matches `[A-Za-z0-9][A-Za-z0-9_-]*`. `v1`, `playground`, and `docs` are reserved host names, so an example cannot use them. `package.json` `"name"` equals the directory name.

## Required project tree

```text
<slug>/
├── README.md                 cookbook page: what it does and how to run it
├── package.json              pnpm; check runs typecheck, test, and validate
├── pnpm-lock.yaml
├── tsconfig.json
├── .gitignore
├── bot/
│   ├── agent.ts              defineAgent
│   └── instructions.md       always-on prompt
└── test/                     unit tests (`*.test.ts`)
```

`AGENTS.md` and `evals/` are optional. Add `AGENTS.md` when coding agents need notes beyond the README. The served prompt stays `bot/instructions.md`. Add `evals/` when the template has model-turn cases:

```text
├── AGENTS.md                 optional notes for coding agents
└── evals/                    optional
    ├── evals.config.ts
    └── <suite>.eval.ts
```

`README.md` tells a reader how to install with pnpm and how to run `pnpm check`. It states that model turns need `CURSOR_API_KEY` and that `validate`, `info`, and `tool call` do not.

Templates use pnpm. `package.json` sets `"packageManager": "pnpm@10.9.0"`, `"private": true`, and `"type": "module"`. Depend on `@grok/agent-sdk`. Add other packages, including `zod`, only when the template uses them, and say why in the README. Dev dependencies include `typescript`, `tsx`, and `@types/node`. Scripts:

```json
{
  "typecheck": "tsc -p tsconfig.json --noEmit",
  "test": "node --import tsx --test \"test/**/*.test.ts\"",
  "validate": "agent-sdk validate --dir .",
  "dev": "agent-sdk dev --dir .",
  "check": "pnpm typecheck && pnpm test && pnpm validate"
}
```

When `evals/` contains unit tests, the `test` script also includes `evals/**/*.test.ts`. `check` is the gate: typecheck, unit tests, and `agent-sdk validate`. A `check` script that only runs `tsc --noEmit` does not meet this contract.

`engines.node` is `>=22.13.0`. `tsconfig.json` is strict, `noEmit`, and includes `bot/**/*.ts` and `test/**/*.ts`. Include `evals/**/*.ts` when that directory exists. tsx runs tests and does not typecheck them; `pnpm typecheck` does.

`.gitignore` covers `node_modules`, `.env`, `.env.*`, `.agent-serve`, and `memory`. Commit `pnpm-lock.yaml`. Do not commit `package-lock.json`. `agent-sdk init` writes an npm lockfile; replace it by setting `packageManager` and running `pnpm install` from the example directory.

## `bot/` discovery

Only these paths are agent surface. Anything else under `bot/` is a validation warning or an ignored file.

| Path | Rule |
| --- | --- |
| `agent.ts` | Default-export `defineAgent`. Model effort and speed are `params`, as `{ id: "grok-4.7", params: [...] }`. |
| `instructions.md` | Required on the root agent. Identity, when to call each tool, and the output shape. A few short sections. |
| `instructions.ts` or `instructions/` | Allowed when the prompt is generated or split. `instructions/` files join in filename order. |
| `tools/<name>.ts` | One tool. The filename is the name the model sees. |
| `skills/` | On-demand procedures. A packaged skill is `<name>/SKILL.md` with `description` frontmatter. |
| `mcp-connections/<name>.ts` | MCP the model, server tools, and handlers can use. |
| `host-connections/<name>.ts` | Privileged MCP for `ctx.host.mcp` and `mcp oauth`. The model never sees these. |
| `subagents/<id>/` | Child agent. `description` is required. `instructions.md` or inline `instructions`. |
| `extensions/<ns>.ts` | Mounted extension or Cursor plugin. Contributions are named `<ns>__<name>`. |
| `channels/<name>.ts` | Slack, GitHub, Teams, or custom HTTP. |
| `hooks/<name>.ts` | Observe-only subscribers. |
| `artifacts.ts` | `defineArtifacts`. |
| `schedules/` | Cron. Schedules stay quiet under `--dev`. |
| `reminders/*.ts` | Named reminder handlers. |
| `sandbox/workspace/**` | Files copied into each local session workspace. |
| `lib/` | Shared imports. Discovery skips this folder. |

`bot/evals/` is ignored. Evals live at the project root. Discovery rejects `bot/result.ts`. To act on a turn's decision, record it with a tool and handle it from a `turn.completed` hook.

Empty `.gitkeep` directories from `init` may be deleted once the example has the folders it uses.

### Tools

Each file under `bot/tools/` default-exports one `defineTool` from `@grok/agent-sdk/tools`.

- Import `zod` at the top of the file (`import * as z from "zod/v4"`).
- Give the model a `description` that says when to call the tool.
- Validate input with `inputSchema`.
- Set `effect` to `"read"`, `"write"`, or `"idempotent"`. A missing `effect` is a write: dry-run stubs it, and Agent SDK runs it only once.
- Set `dryRunResult` on writes and idempotent tools so the stub matches the real return shape.
- Return a string, an object literal, or a `type` alias. An `interface` return fails `tsc` because it has no index signature.
- Prefer `execution: "server"`. Use `execution: "agent"` only when the tool must run beside the checkout, and keep `"shell"` on the agent allowlist so the script can run.
- Guard external writes with `ctx.session.purpose === "eval"` and return a shaped result so evals can still assert the decision.
- Read hosted secrets inside `execute`, not at module scope.

A side effect that must happen (approve, post, deploy, dedupe) belongs in the tool or the channel. Wording, classification, and reply shape stay in `instructions.md` or a skill.

### Instructions, skills, and hooks

Instructions stay in context on every turn. Skills hold checklists and multi-step procedures the model needs only sometimes. A skill `description` says when to load it.

Hooks subscribe after an event is recorded. They can meter, journal, or mirror. They cannot change the prompt, the turn, or the reply. A stalled hook blocks later hooks on that session, so outbound calls have a timeout. Skip paging and other external effects when `ctx.session.purpose === "eval"`.

State another process must see goes in `ctx.host.kv` (JSON) or `ctx.host.files` (bytes). Prefix per-session keys with `ctx.session.id`. A module-level `Map` is empty after the host replaces the process.

### Agent config

Leave `persistent` unset. Discovery rejects it. Leave `SemanticSearch` and `semSearch` out of `tools`; semantic search is removed.

Turn on `local.sandbox` when a turn reads untrusted input such as a webhook, a pull request diff, or inbound chat. Leave `local.cwd` unset when the example lives inside this cookbook repo, so the session does not inherit the cookbook's rules and skills. Point `cwd` at a checkout only when the agent must work inside that tree.

An account MCP file is `account.ts`. The filename `cursor.ts` is reserved. Set `advertiseTools: true` when a local MCP server should expose named tools.

### Channels

Slack, Teams, and GitHub channels come from the SDK packs (`slackChannel`, `teamsChannel`, `githubChannel`). Replies and tracker comments are channel events or authored tools, not hooks.

### Evals

Add `evals/` when the template needs model-turn cases. A template that only has deterministic unit tests keeps those in `test/` and omits `evals/`.

When `evals/` is present, `evals/evals.config.ts` default-exports `defineEvalConfig`. `maxConcurrency` is at most `200` (the scaffold uses `20`).

Each `evals/**/*.eval.ts` is a suite. The case id is the path under `evals/` (or an explicit `id`). A suite exports `defineEval` with either `test` or `cases`.

Gate the decision, in this order:

1. `t.succeeded()`
2. The tool that should run, and the tempting tool that should not
3. A shape check (`includes`, `satisfies`, or `matches`) on parsed fields

Exact reply sentences are out of scope. Keep a suite to a handful of gates. Pin inputs; a live id that drifts does not belong in a smoke case. Tag the bring-up case `smoke`.

### TypeScript

- Imports stay at the top of the module.
- A `switch` on a discriminated union or an event type ends with a `never` check in `default`.
- Unit tests live in `test/**/*.test.ts`. Discovery skips a `*.test.ts` left next to a hook.

### Secrets

Examples use environment names (`CURSOR_API_KEY`, webhook secrets, `LINEAR_WEBHOOK_SECRET`). A committed file contains no secret value, no `.env`, and no real token. README samples use placeholders.

## Checks before a pull request

From the example directory:

```bash
pnpm install
pnpm check
```

`pnpm check` runs typecheck, the `test/` suite, and `agent-sdk validate --dir .`. When the template has evals, also run `pnpm exec agent-sdk eval --dir . --list`. `info` is available as `pnpm exec agent-sdk info --dir . --json`.

`validate` exits non-zero on errors. When `info` omits a tool or channel, the file is in the wrong directory or has the wrong extension. Fix the path before adding a second copy of the definition.
