# finops-analysis-bot

Agent SDK project (`@grok/agent-sdk`). This file is
for coding agents editing the project. The served agent's prompt is
`bot/instructions.md`.

## Loop

```bash
agent-sdk validate --dir .
agent-sdk info --dir . --json
agent-sdk run --dir . --message "..."
agent-sdk eval --dir .
pnpm check
pnpm typecheck
pnpm test
```

Run the CLI under Node, never Bun.

## Layout

- `bot/instructions.md` is the always-on prompt. Keep it short.
- `bot/tools/<name>.ts` is one tool per file. The filename is the tool name.
- `bot/lib/` is shared code. Never discovered.
- `evals/` is filesystem evals (`evals/evals.config.ts` required).
  Not `bot/evals/`. That path is ignored.

## README

`README.md` is the full reference for this agent. Keep it current in the
same change as the code. Do not leave it for a follow-up.

- Update it when you add, remove, or rename a tool, an env variable, a
  report section, a schema column, a Slack placeholder, a file, a pnpm
  script, or a dependency, and when you change a spend rule, the
  schedule, the model, the egress hosts, or the deploy steps.
- `pnpm test` runs `test/readme.test.ts`. It compares the README's tables,
  template, layout, and links with the code and fails on a mismatch. Fix
  the README, not the test. Change the test only when the README's
  structure changes.
- The test cannot check prose. Reread "How it works", "Spend rules",
  and "Change the report" after a behaviour change, and rerun any command
  whose output the README quotes.

## Do not

- Grow host TypeScript for formatting, classification, or reply composition.
  That stays in instructions/skills. Host code owns auth, idempotency,
  evidence seeding, and side-effect gates.
- Move the FinOps charts or Slack text into the model prompt. They are
  rendered from the computed report object in `bot/lib/metrics.ts` so the
  same rows always produce the same thread. A page view, if added later,
  must render that same object.
- Add npm deps on a first cut. Stick to what `@grok/agent-sdk` already ships.
- Point `serve` at a parent folder during bring-up. It mounts every sibling.

## Report format

- The report is a Slack thread: a parent message, then one PNG chart per section. `bot/lib/sections.ts` decides what each reply says and charts, `bot/lib/chart-svg.ts` draws it, and `bot/lib/delivery.ts` posts it.
- `examples/<slug>/` holds the reference reports: `highlights.txt`, `thread.json`, and one PNG per section. Look at the PNGs before changing the charts.
- After a change to the renderer, the theme, or the sample data, run `pnpm report:examples` and commit the output. `pnpm test` compares the committed text and chart hashes with a fresh run.
- Every shape and string in a chart goes through `rect` and `text` in `bot/lib/chart-svg.ts`, which set the `data-role` that `evals/report-design/` reads. After a design change, update `evals/report-design/expected-charts.ts` and run `pnpm eval:design`.
- Load fonts only through `fontOptions` in `bot/lib/chart-text.ts`. With no font file, resvg draws no text and reports no error.
- Pass every value from a row through `slackText` before it goes into a Slack message.

## Pointers

- Package loop: `node_modules/@grok/agent-sdk/AGENTS.md`
- Skills: `node_modules/@grok/agent-sdk/skills/` (`create-agent`, `deploy`, `evals`, `hillclimb`, `debug`)
- Docs: `npx @grok/agent-sdk docs`
- LLM docs index: `node_modules/@grok/agent-sdk/dist/docs/llms.txt`
