# Agent SDK example structure

Apply these rules to every change under `agent-sdk/`. The authoring contract is [Agent SDK coding standards](../CODING-STANDARDS.md). Flag a violation in the diff even when the rest of the example looks fine.

`agent-sdk/` itself is the cookbook section. `README.md`, `CODING-STANDARDS.md`, and `.cursor/` are the only files that belong at that root. Any other new file or directory is an example project and must match the tree below.

## Required tree

Each example is a directory `<slug>/` whose name matches `[A-Za-z0-9][A-Za-z0-9_-]*` and is not `v1`, `playground`, or `docs`. Flag a missing required file, and flag `package.json` `"name"` when it differs from `<slug>`.

Required:

- `README.md` with what the agent does, `npm run check`, and `agent-sdk validate --dir .`
- `AGENTS.md` stating that the served prompt is `bot/instructions.md`
- `package.json` with `"private": true`, `"type": "module"`, `"engines": { "node": ">=22.13.0" }`, `"check": "tsc --noEmit"`, `"dev": "agent-sdk dev"`, and dependencies limited to `@grok/agent-sdk` and `zod` unless the README justifies another package
- `package-lock.json`
- `tsconfig.json` with `strict`, `noEmit`, and `include` covering `bot/**/*` and `evals/**/*`
- `.gitignore` listing `node_modules`, `.env`, `.env.local`, `.agent-serve`, and `memory`
- `bot/agent.ts` default-exporting `defineAgent`
- `bot/instructions.md` (or `bot/instructions.ts` / `bot/instructions/` when the prompt is generated or split)
- `evals/evals.config.ts` default-exporting `defineEvalConfig` with `maxConcurrency` at most 200
- at least one `evals/**/*.eval.ts`

Flag Bun (`bun.lock`, `bunfig.toml`, a Bun shebang) and a committed `.env`, secret, or live token.

## Discovery paths

Under `bot/`, the only allowed top-level entries are `agent.ts`, `instructions.md`, `instructions.ts`, `instructions/`, `tools/`, `skills/`, `mcp-connections/`, `host-connections/`, `subagents/`, `extensions/`, `channels/`, `hooks/`, `artifacts.ts`, `schedules/`, `reminders/`, `sandbox/`, and `lib/`.

Flag:

- `bot/result.ts` or any `bot/evals/` path
- a tool defined outside `bot/tools/<name>.ts`
- an eval file outside the project-root `evals/` directory
- a new directory under `bot/` that is not in the list above
- `bot/mcp-connections/cursor.ts` (the account connection file is `account.ts`)
- a `defineAgent` config that sets `persistent`, or a `tools` allowlist that names `SemanticSearch` or `semSearch`
- a model id that encodes effort or speed in the id string, such as `grok-4.7-high` or `grok-4.7-fast`. Those settings belong in `params`

Empty `.gitkeep` folders from `agent-sdk init` are optional. Do not flag their absence.

## Tools, hooks, and evals

Flag a file in `bot/tools/` that:

- exports more than one tool, or exports a tool whose name is not the filename
- omits `effect` (`"read"`, `"write"`, or `"idempotent"`)
- returns an `interface` from `execute`
- places an import below other statements
- performs an external write with no `ctx.session.purpose === "eval"` guard

Flag a hook that edits the prompt, writes the reply, or posts to Slack, GitHub, or a tracker. Those belong on a channel or an authored tool. Flag a hook that pages or calls the network with no eval-purpose guard and no timeout.

Flag module-level `Map`, `Set`, or mutable state used as memory the next request must see. That state belongs in `ctx.host.kv` or `ctx.host.files`.

Flag an eval that asserts the exact wording of a reply, omits `t.succeeded()`, or omits a `calledTool` / `notCalledTool` check when the example has tools. Flag `maxConcurrency` above 200.

Flag a subagent directory whose `defineAgent` call has no `description`.

Flag `local.cwd` pointed at the cookbook checkout. Session workspaces inherit ancestor `AGENTS.md` and `.cursor` rules, so an example inside this repo leaves `cwd` unset unless the README says the agent must edit that tree.
