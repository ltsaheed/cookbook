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
  report section, a schema column, a Slack placeholder, a file, an npm
  script, or a dependency, and when you change a spend rule, the
  schedule, the model, the egress hosts, or the deploy steps.
- `pnpm test` runs `test/readme.test.ts`. It compares the README's tables,
  template, layout, and links with the code and fails on a mismatch. Fix
  the README, not the test. Change the test only when the README's
  structure changes.
- The test cannot check prose. Reread "How a run works", "Spend rules",
  and "Change the report" after a behaviour change, and rerun any command
  whose output the README quotes.

## Do not

- Grow host TypeScript for formatting, classification, or reply composition.
  That stays in instructions/skills. Host code owns auth, idempotency,
  evidence seeding, and side-effect gates.
- Move the FinOps PDF, charts, or Slack highlights into the model prompt.
  Those are rendered from the computed report object in `bot/lib/metrics.ts`
  so the same rows always produce the same bytes. A page view, if added
  later, must render that same object.
- Add npm deps on a first cut. Stick to what `@grok/agent-sdk` already ships.
- Point `serve` at a parent folder during bring-up. It mounts every sibling.

## Report format

- `examples/<slug>/` holds the reference reports: `report.pdf`, one `page-N.png` per page, and `highlights.txt`. Look at the PNGs before changing `bot/lib/pdf.ts`, `bot/lib/theme.ts`, or `bot/lib/logo.ts`.
- Page 1 stays the cover with the day's results. Every page keeps the logo header and the numbered footer.
- After a renderer, theme, or sample-data change, run `pnpm report:examples` (needs `pdftoppm`) and commit the output. `pnpm test` compares the committed PDFs with a fresh render.
- `evals/report-design/` grades the cover, tables, charts, and tiles from the `marks` that `renderPdf` returns. Draw through `paint` and `fill` in `bot/lib/pdf.ts` so every string and rectangle is recorded. After a design change, update the contract at the top of `evals/report-design/checks.ts` and run `pnpm eval:design`.

## Pointers

- Package loop: `node_modules/@grok/agent-sdk/AGENTS.md`
- Skills: `node_modules/@grok/agent-sdk/skills/` (`create-agent`, `deploy`, `evals`, `hillclimb`, `debug`)
- Docs: `npx @grok/agent-sdk docs`
- LLM docs index: `node_modules/@grok/agent-sdk/dist/docs/llms.txt`
