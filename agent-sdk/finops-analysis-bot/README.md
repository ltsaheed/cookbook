# FinOps analysis bot

A scheduled Agent SDK agent. Every day at 20:00 UTC it reads one complete UTC day of Cursor agent turn runs and session runs, renders a PDF, and posts that PDF to Slack with a fixed highlights message.

The PDF, the charts, the tables, and the Slack text are rendered in code from one computed report object. The same rows always produce the same PDF bytes and the same message. The model does not choose numbers, colours, section order, or wording. A later page view can render that same object. This template does not build the page.

## Getting started

Use Node.js 22.13 or newer.

```bash
cd agent-sdk/finops-analysis-bot
npm install
```

Run the sample day with no Supabase URL and no Slack token:

```bash
npm run report:sample
```

That writes:

- `examples/finops-sample-report.pdf`
- `examples/finops-sample-report-page1.png`
- `examples/finops-highlights.txt`

The command builds the report twice and exits non-zero if the PDF, the highlights, or the first-page PNG differ. The PNG step needs `pdftoppm` (Poppler).

```bash
npm test
npm run check
```

## What the report covers

The section order is fixed in `bot/lib/theme.ts`:

1. Breakdown of model spend: average cost per turn, highest spending turn, average cost per session, highest spending session
2. Cost per category
3. Cost per feature
4. Cost per bugfix
5. Breakdown by team
6. Expenditure on failures
7. Tool calls spending breakdown
8. Ticket in-progress to failure cost

Turn cost is the spend total. Session cost is reported from session rows and is not added to turn cost. Tool-call cost is not added to turn cost.

A ticket is in-progress to failure when that UTC day has both a turn with `ticket_status = in_progress` and a turn with `outcome = failure` or `ticket_status = failed`. The cost is every turn on that ticket that day.

The schedule reports the previous complete UTC day. A fire at 2026-11-30 20:00 UTC reports 2026-11-29.

## Assumed schema

The real Supabase shape is unknown. Physical table and column names live only in [`schema/assumed-schema.ts`](schema/assumed-schema.ts).

| Logical data | Assumed table | Grain |
| --- | --- | --- |
| Agent turn runs | `otel_turn_run` | One row per turn |
| Agent session runs | `otel_session_run` | One row per session |

Turn columns: `turn_id`, `session_id`, `business_id`, `started_at`, `model`, `input_tokens`, `output_tokens`, `cost_usd`, `team`, `category`, `feature_key`, `bugfix_key`, `ticket_id`, `ticket_status`, `outcome`, `tool_calls`.

Session columns: `session_id`, `business_id`, `started_at`, `model`, `cost_usd`, `team`, `outcome`, `turn_count`, `ticket_id`, `ticket_status`.

Allowed values:

- `category`: `feature`, `bugfix`, `investigation`, `other`
- `outcome`: `success`, `failure`
- `ticket_status`: `in_progress`, `failed`, `done`, `cancelled`, or null
- `tool_calls`: JSON array of `{ "name", "cost_usd", "outcome" }`

`started_at` is `timestamptz`. The report window is that UTC day, inclusive of 00:00:00Z and exclusive of the next midnight. Costs are `numeric`. The code parses them as decimal strings and sums integer cents.

`category = feature` requires `feature_key`. `category = bugfix` requires `bugfix_key`.

Costs, token counts, and turn counts must not be negative, and a turn id or session id may appear only once in a day. A row that breaks a rule stops the report with an error that names the row. Nothing is charted from a day with a bad row.

Sample rows are logical JSON in [`sample-data/day.json`](sample-data/day.json). [`sample-data/seed.sql`](sample-data/seed.sql) is generated from that file plus the schema. Load the seed into a scratch database only. The agent never runs it.

## Remap the schema

Edit `name` (and `ddl` if the type differs) in `schema/assumed-schema.ts`. The SQL in `scripts/query-turns.ts` and `scripts/query-sessions.ts` interpolates those identifiers. Logical aliases such as `cost_usd` stay as they are.

```ts
costUsd: { name: "spend_usd", ddl: "numeric(14, 6) not null" },
```

That becomes `spend_usd::text as cost_usd` in the turn query. Do not paste the physical names into the scripts. If a source column cannot cast to the existing target (`::text`, `::int`, `::timestamptz`, `::jsonb`), change that cast in the script.

Regenerate the scratch seed after a rename:

```bash
npx tsx scripts/render-seed.ts
```

## Configuration

Copy `.env.example` to `.env.local`. Never commit real tokens.

| Variable | Purpose |
| --- | --- |
| `FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL` | Read-only Postgres URL. Include `sslmode=require` for Supabase. |
| `FINOPS_ANALYSIS_BOT_BUSINESS_ID` | Business filter. Sample data uses `cursor`. |
| `FINOPS_ANALYSIS_BOT_DATA_SOURCE` | `sample` or `supabase`. Default is `sample` when the URL is unset. |
| `FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN` | Bot token used only to upload the PDF. |
| `FINOPS_ANALYSIS_BOT_SLACK_CHANNEL` | Channel ID, such as `C0123ABCDEF`. |
| `FINOPS_ANALYSIS_BOT_DELIVERY` | `file` or `slack`. Default is `slack` when both Slack values are set. |
| `FINOPS_ANALYSIS_BOT_CRON` | 5-field cron. Default `0 20 * * *`. |
| `FINOPS_ANALYSIS_BOT_TIMEZONE` | Must be `UTC`, `GMT`, or `Etc/UTC`. |

Agent SDK evaluates schedule cron in UTC. A non-UTC timezone is rejected so the report day cannot drift.

Slack is outbound only. The schedule is the production trigger. There is no mention or DM channel.

## Tools

| Tool | Effect |
| --- | --- |
| `load_turn_runs` | Runs `scripts/query-turns.ts`. Returns a count, a total, and a hash. |
| `load_session_runs` | Runs `scripts/query-sessions.ts`. Same shape. |
| `build_daily_report` | Runs both scripts again, renders the PDF, stores it. |
| `post_daily_report` | Renders again from the query, posts the PDF and the template, or writes files when delivery is `file`. |

The queries are a single `SELECT` with `$1` business id, `$2` window start, and `$3` window end. The database session uses `begin read only`. Eval sessions force the sample file and file delivery, so they do not call Supabase or Slack.

The schedule handler calls these four tools in order. It does not start a model turn.

## Evals

`evals/report-design/` checks that every table, chart, and tile is right for each metric, across days of good, missing, distorted, and invalid data. The PDF is rendered in code, so these cases send no model turn and need no Cursor credential.

```bash
npm run eval:design                              # every case
npx agent-sdk eval --dir . --tag missing         # one group
npx agent-sdk eval --dir . report-design/distorted-outlier
```

| Group | What must hold |
| --- | --- |
| `correct` | Ordinary days. Every figure, row, and bar matches the raw rows. |
| `missing` | No turns, no sessions, no failures, or no optional fields. An empty table says "No rows.", draws no bars, and no average divides by zero. |
| `distorted` | Valid but extreme rows: one huge outlier, all-zero costs, ties, 90-character names, names Helvetica cannot draw, tables that cross pages, sub-cent costs, nine-figure costs. The layout holds and the figures stay right. |
| `malformed` | Invalid rows: a feature with no key, an unknown outcome, a cost of `12,50`, a negative cost, a duplicate turn. The report refuses to render. The error names the rule and, when the row has an id, the row. |

Each case that renders is graded in 14 parts, so a failure names the metric it belongs to:

- One part per report section. The table has the agreed columns. Its rows, order, counts, costs, and shares match figures worked out from the raw rows by `oracle.ts`, which shares no code with `bot/lib`. Each bar is in proportion to its amount, a zero amount has no bar, a non-zero amount has a visible one, and colours follow the palette in row order.
- `structure`: the eight sections appear once each, in order, and each page header carries the turn and session totals.
- `geometry`: nothing sits outside the margins or below the page's bottom limit, no text is wider than its box, and nothing overlaps.
- `pagination`: every page has its header and "Page n of N", a table that crosses a page repeats its header row, and no heading is left alone at the foot of a page.
- `artifact`: two renders give the same bytes, and the rectangles and text read back out of the PDF match what the renderer recorded.
- `highlights`: the Slack text carries the same figures as the PDF.
- `scenario`: the case's own proof, such as which sections are empty or that a one-cent row kept a 1pt bar.

`npm test` runs the same cases. It also breaks a correct report on purpose, with faults such as a bar out of proportion, a renamed column, or a ticket that never failed, and fails if the part that owns the fault does not notice.

To add a case, append to `renderCases` or `rejectCases` in `evals/report-design/cases.ts`. A render case lists its raw rows and the sections that must be empty. The expected figures are computed from the rows, so there is nothing else to fill in.

`evals/smoke.eval.ts` is the one eval that runs a model turn. It needs a Cursor credential.

## Deploy

The project has to be pushed before a deploy. From your own terminal, after `npm run check`:

```bash
npx @grok/agent-sdk validate --dir .
npx @grok/agent-sdk deploy --dir . --dry-run
npx @grok/agent-sdk deploy --dir .
```

Set the secrets by name, not by pasting them into the shell history as arguments:

```bash
printf %s "$FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL" | npx @grok/agent-sdk secret set finops-analysis-bot FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL
printf %s "$FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN" | npx @grok/agent-sdk secret set finops-analysis-bot FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN
printf %s "$FINOPS_ANALYSIS_BOT_SLACK_CHANNEL" | npx @grok/agent-sdk secret set finops-analysis-bot FINOPS_ANALYSIS_BOT_SLACK_CHANNEL
```

Use a Slack bot token that can upload files to the channel, and invite the bot to that channel. Hosted egress allows `*.supabase.co`, `*.pooler.supabase.com`, `slack.com`, and `files.slack.com`.

`serve --dev` does not fire the cron. Dispatch it by hand:

```bash
curl -X POST http://127.0.0.1:3000/finops-analysis-bot/v1/dev/schedules/daily-finops
```

Manage the deployment at https://cursor.com/dashboard/deployed-agents.

## Layout

```text
bot/agent.ts                         model and hosting
bot/instructions.md                  what the model may and may not change
bot/schedules/daily-finops.ts        20:00 UTC, tools only, no model turn
bot/tools/                           one tool per file
bot/lib/metrics.ts                   the computed report object
bot/lib/pdf.ts                       PDF from that object
bot/lib/highlights.ts                Slack text from that object
schema/assumed-schema.ts             the only physical names
scripts/query-turns.ts               read-only turn SQL
scripts/query-sessions.ts            read-only session SQL
sample-data/                         one day of rows and a scratch seed
templates/slack-highlights.txt       the Slack template
evals/report-design/                 table and chart checks, no model turn
evals/smoke.eval.ts                  tool order on a model turn
examples/                            committed sample PDF and PNG
```
