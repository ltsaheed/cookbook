# Agent SDK

Copyable agents built with [`@grok/agent-sdk`](https://cursor.com/docs/agent-sdk). Each example is its own project: behavior lives in `bot/`, and checks live in `evals/` beside it.

Agent SDK loads files by path. [Coding standards](CODING-STANDARDS.md) are the layout contract for this folder. Bugbot reviews changes here with [`.cursor/BUGBOT.md`](.cursor/BUGBOT.md) and flags an example that drifts from that tree.

Scaffold a new example from this directory:

```bash
npx --yes "@grok/agent-sdk@0.7.4" init ./<slug> --json
```

Use Node 22.13 or newer. Model turns need a Cursor API key (`CURSOR_API_KEY`). `agent-sdk validate` does not.

## Examples

Examples land as sibling directories of this file. Each one has a README, `bot/agent.ts`, `bot/instructions.md`, and `evals/`.
