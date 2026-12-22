# FinOps analysis bot

A scheduled [Agent SDK](https://cursor.com/docs/agent-sdk) agent. Every day at 20:00 UTC it reads one complete UTC day of Cursor agent turn runs and session runs, renders a PDF, and posts that PDF to Slack with a fixed highlights message.

The PDF, the charts, the tables, and the Slack text are rendered in code from one computed report object. The same rows always produce the same PDF bytes and the same message. The model does not choose numbers, colours, section order, or wording.

![Cover page of the sample report](examples/standard-day/page-1.png)

The full sample is [`examples/standard-day/report.pdf`](examples/standard-day/report.pdf) (four pages). It is built from [`sample-data/day.json`](sample-data/day.json) and needs no Supabase URL and no Slack token. [Report format](#report-format) describes the layout and lists two more reference reports.

Everything lives in one standalone agent project:

- [`bot`](bot) holds the agent definition and prompt, the one schedule, the four tools, and the shared code: config, row parsing, metrics, the PDF renderer, the Slack text and upload, and the read-only database client.
- [`scripts`](scripts) and [`schema`](schema) hold the two read-only SQL query scripts and the only file that names physical tables and columns.
- [`templates`](templates) holds the Slack message template.
- [`sample-data`](sample-data) and [`examples`](examples) hold the sample rows and the committed reference reports built from them.
- [`test`](test) holds fast offline tests, including the one that checks this README against the code.
- [`evals`](evals) holds the one-message smoke eval and the report design evals, which grade every part of the rendered PDF.

> **Status.** Checked offline by the type check, the unit tests, the design evals, and `agent-sdk validate`. No test calls a live database or Slack workspace: the SQL is checked as text, and the Slack upload against recorded requests. Start with `FINOPS_ANALYSIS_BOT_DELIVERY=file` and compare the PDF with the samples before you turn on Slack.

## Contents

- [At a glance](#at-a-glance)
- [How it works](#how-it-works)
- [Run the checks](#run-the-checks)
- [Run it locally](#run-it-locally)
- [Configure the agent](#configure-the-agent)
- [Report sections](#report-sections)
- [Report format](#report-format)
- [Spend rules](#spend-rules)
- [Slack message](#slack-message)
- [Assumed schema](#assumed-schema)
- [Remap the schema](#remap-the-schema)
- [Tools](#tools)
- [Schedule](#schedule)
- [Model and instructions](#model-and-instructions)
- [Safety](#safety)
- [Telemetry (OTLP)](#telemetry-otlp)
- [Tests and evals](#tests-and-evals)
- [Deploy](#deploy)
- [Change the report](#change-the-report)
- [Troubleshooting](#troubleshooting)
- [Layout](#layout)
- [Dependencies](#dependencies)
- [Keeping this README current](#keeping-this-readme-current)

## At a glance

| | |
| --- | --- |
| Trigger | One schedule, `bot/schedules/daily-finops.ts`, cron `0 20 * * *` in UTC, set in code |
| Report day | The previous complete UTC day. A fire at 2026-11-30 20:00 UTC reports 2026-11-29 |
| Input | Turn runs and session runs for one business id, from Supabase Postgres or the sample file |
| Output | A PDF and a nine-line Slack message, both stored in agent files and posted to one Slack channel |
| Model use | None on the schedule. The handler calls the four tools itself |
| Database access | Two parameterized `SELECT` statements inside `begin read only` |
| Slack | Outbound only. There is no mention or DM channel |
| State | The posted PDF hash per business and day, so the same report is not posted twice |
| Not built | A page view, inbound Slack, and alerts. A page view would render the same report object |

## How it works

```mermaid
flowchart TD
  S["Schedule<br/>bot/schedules/daily-finops.ts<br/>cron 0 20 * * * UTC"] -->|"reportDate = previous UTC day"| L["Load rows<br/>load_turn_runs, load_session_runs"]
  L --> Q["scripts/query-turns.ts<br/>scripts/query-sessions.ts"]
  Q -->|"source sample"| J[("sample-data/*.json")]
  Q -->|"source supabase, read only"| DB[("Postgres")]
  Q --> R["bot/lib/rows.ts<br/>strict rows, costs in integer cents"]
  R --> B["Build report<br/>build_daily_report"]
  B --> M["bot/lib/metrics.ts<br/>one DailyReport object"]
  M --> P["bot/lib/pdf.ts<br/>PDF"]
  M --> H["bot/lib/highlights.ts<br/>Slack text"]
  P --> F["Agent files<br/>businessId/reportDate.pdf<br/>businessId/reportDate.highlights.txt"]
  H --> F
  F --> O["Post<br/>post_daily_report"]
  O -->|"delivery file"| E1["Stop: files only"]
  O -->|"PDF hash already posted"| E2["deduped: no Slack call"]
  O -->|"delivery slack, new hash"| SL[("Slack channel")]
  MODEL["Model grok-4.7<br/>bot/instructions.md"] -.->|"only when a person messages the agent<br/>calls the same four tools"| L

  classDef code fill:#e6f4ea,stroke:#1e7e34,color:#111
  classDef ext fill:#eceff1,stroke:#607d8b,color:#111
  classDef model fill:#fff3e0,stroke:#e65100,stroke-dasharray:4 3,color:#111
  class S,L,Q,R,B,M,P,H,F,O,E1,E2 code
  class J,DB,SL ext
  class MODEL model
```

Green boxes are deterministic code with no model: the schedule, the tools, the row checks, the metrics, the PDF, and the Slack text. Grey boxes are the data and Slack. The dashed box is the model, which is off the scheduled path. A person can start it with `agent-sdk run` or `agent-sdk chat`, and it can only call the same four tools. Build and post each re-run the query and the render, which the diagram shows once.

1. The schedule fires and computes `reportDate` as the previous UTC day.
2. It calls `load_turn_runs`, then `load_session_runs`. Each runs its query script as a child process and returns a row count, a total, and a hash of the rows. Rows never pass through the model.
3. It calls `build_daily_report`. This queries both tables again, computes one `DailyReport`, renders the PDF and the highlights from it, and stores both in agent files.
4. It calls `post_daily_report`. This recomputes the same artifacts from a fresh query, stores them, and uploads the PDF to Slack with the highlights as the message. If that day's PDF hash was already posted, it returns `deduped` and does not call Slack.
5. If any tool returns an error, the handler throws and the run fails. Nothing is posted.

Four design boundaries carry the architecture:

1. **No model on the schedule.** [`bot/schedules/daily-finops.ts`](bot/schedules/daily-finops.ts) calls the four tools with `callTool`, so no model turn starts and no session is created. The model is only reachable by a person, and its [instructions](bot/instructions.md) keep it to those tools.
2. **One report object feeds everything.** [`bot/lib/metrics.ts`](bot/lib/metrics.ts) computes a single `DailyReport`. [`bot/lib/pdf.ts`](bot/lib/pdf.ts) and [`bot/lib/highlights.ts`](bot/lib/highlights.ts) read only that object, so the PDF and the Slack text cannot disagree and the same rows always give the same bytes.
3. **The only input is the date.** Every tool takes `reportDate` and queries the database itself. No tool takes a number, a row, or a layout from an earlier step.
4. **Read only, and strict about rows.** The queries are parameterized `SELECT` statements inside `begin read only`. [`bot/lib/rows.ts`](bot/lib/rows.ts) rejects a bad row instead of skipping it, so a wrong total is never posted.

The [Layout](#layout) tree at the end lists what each file does.

## Run the checks

Requires Node.js 22.13.0 or newer and pnpm 10. Run the CLI under Node, never Bun.

```bash
cd agent-sdk/finops-analysis-bot
pnpm install
```

Check the project:

```bash
pnpm check        # typecheck, unit tests, agent-sdk validate
pnpm typecheck    # tsc --noEmit
pnpm test         # unit tests with the sample days
pnpm validate     # agent-sdk validate --dir .
pnpm info         # discovered tools, schedules, model, and hosting config
```

Build the sample report:

```bash
pnpm report:sample
```

That writes these files into `examples/standard-day/` and prints their paths:

- `report.pdf`
- `highlights.txt`
- `page-1.png` to `page-4.png`, one per page

The command builds the report twice and exits non-zero if the PDF, the highlights, or a page PNG differ. The PNG step needs `pdftoppm` from Poppler. Without Poppler, build the PDF and the highlights only:

```bash
node --import tsx scripts/run-report.ts --date 2026-11-29 --out examples/standard-day
```

Model turns (`agent-sdk run`, `chat`, and `eval`) need a Cursor API key in `CURSOR_API_KEY`. `validate`, `info`, `tool call`, the dev schedule dispatch, and every `pnpm` script above do not.

## Run it locally

All of these use the sample day unless you set the Supabase and Slack variables in [Configure the agent](#configure-the-agent).

### Call one tool

```bash
npx agent-sdk tool call load_turn_runs --dir . --input '{"reportDate":"2026-11-29"}'
npx agent-sdk tool call post_daily_report --dir . --state-root /tmp/finops-state --input '{"reportDate":"2026-11-29"}'
```

For the sample day, `load_turn_runs` returns 9 rows and `$22.15`, and `post_daily_report` returns `"delivered": "file"`.

`tool call` starts a one-off local host. Without `--state-root` its files go to a temporary folder. With it, the PDF is at `<state-root>/finops-analysis-bot/files/deployment/finops/<businessId>/<reportDate>.pdf`, next to `<reportDate>.highlights.txt`.

### Fire the schedule by hand

`pnpm dev` serves the agent on port 3000 with the cron runner off. Dispatch the schedule from a second terminal:

```bash
pnpm dev
curl -X POST http://127.0.0.1:3000/finops-analysis-bot/v1/dev/schedules/daily-finops
```

The response is `{"scheduleId":"daily-finops","sessionIds":[]}`, and the server log shows the four tools in order. The dispatch always reports the previous UTC day, so it finds sample rows only when run on 2026-11-30 or 2026-11-28 UTC. On other days it produces the empty-day report. The dev server keeps its state in `.agent-serve/`, which is ignored by git.

### Ask the model to run it

```bash
npx agent-sdk run --dir . --message "Run the daily FinOps report for 2026-11-29."
```

This starts one model turn. The instructions tell the model to call the four tools in order with that date and reply with the `highlights` string only. If no date is named, it says the schedule uses the previous complete UTC day and stops.

### Run against a real database

```bash
cp .env.example .env.local
```

Fill in the read-only URL, the business id, and the Slack values in `.env.local`. `agent-sdk dev` and `agent-sdk serve` read `.env.local` on start. `tool call` and the scripts do not, so pass the file to Node:

```bash
node --env-file=.env.local node_modules/@grok/agent-sdk/dist/bin/agent-serve.js tool call load_turn_runs --dir . --input '{"reportDate":"2026-11-29"}'
node --env-file=.env.local --import tsx scripts/run-report.ts --date 2026-11-29 --out /tmp/finops-out
```

The first command names the CLI's JavaScript file because `node_modules/.bin/agent-sdk` is a shell script in a pnpm install, and Node cannot run it.

Leave `FINOPS_ANALYSIS_BOT_DELIVERY=file` until the PDF looks right. With `slack`, a `post_daily_report` call posts to the channel.

## Configure the agent

Every variable is read in [`bot/lib/config.ts`](bot/lib/config.ts). [`.env.example`](.env.example) lists them. Never commit real tokens.

Copy `.env.example` to `.env.local` for local runs. `agent-sdk dev` and `agent-sdk serve` load that file. `agent-sdk tool call` and the scripts do not read it. Start those with `node --env-file=.env.local`, as shown in [Run against a real database](#run-against-a-real-database), or export the values in your shell first.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL` | unset | Read-only Postgres URL. Include `sslmode=require` for Supabase. Required when the source is `supabase` |
| `FINOPS_ANALYSIS_BOT_BUSINESS_ID` | `cursor` | Business filter on both queries |
| `FINOPS_ANALYSIS_BOT_DATA_SOURCE` | `supabase` when the URL is set, else `sample` | `sample` reads the JSON files in `sample-data/`. `supabase` queries the database |
| `FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN` | unset | Bot token, used only to upload the PDF |
| `FINOPS_ANALYSIS_BOT_SLACK_CHANNEL` | unset | Channel id such as `C0123ABCDEF`. A `#name` is rejected |
| `FINOPS_ANALYSIS_BOT_DELIVERY` | `slack` when the token and channel are both set, else `file` | `file` stores the PDF and stops. `slack` also posts it |
| `FINOPS_ANALYSIS_BOT_TIMEZONE` | `UTC` | Must be `UTC`, `GMT`, or `Etc/UTC` |

Agent SDK evaluates schedule cron in UTC. A non-UTC timezone is rejected so the report day cannot drift.

The cron is not an environment value. It is the constant `REPORT_CRON_UTC` in `bot/lib/config.ts`. See [Schedule](#schedule).

The Slack bot needs the `files:write` scope and must be a member of the channel.

## Report sections

The order, ids, and titles are fixed in [`bot/lib/theme.ts`](bot/lib/theme.ts). The PDF is A4 in Helvetica. The sections start on page 2, after the cover. [Report format](#report-format) covers the cover, the header, and the footer.

| # | Title | Id | Contents |
| --- | --- | --- | --- |
| 1 | Breakdown of model spend | `model_spend` | Four tiles: average cost per turn, highest spending turn, average cost per session, highest spending session. Then a table and bars per model with turns, input tokens, output tokens, cost, and share |
| 2 | Cost per category | `cost_per_category` | Turn cost by category, with count, cost, share, and bars |
| 3 | Cost per feature | `cost_per_feature` | Turn cost for category `feature`, by feature key |
| 4 | Cost per bugfix | `cost_per_bugfix` | Turn cost for category `bugfix`, by bugfix key |
| 5 | Breakdown by team | `breakdown_by_team` | Turn cost by team |
| 6 | Expenditure on failures | `expenditure_on_failures` | Three tiles: turn failure spend with its share of turn spend and turn count, successful turn spend, and session failure spend. A table of each failed turn, and a success against failure bar |
| 7 | Tool calls spending breakdown | `tool_calls` | Recorded tool-call cost by tool name |
| 8 | Ticket in-progress to failure cost | `ticket_in_progress_to_failure` | Ticket count and total, then each ticket with its turn count and cost |

A table with rows ends with a total row. A table with no rows prints `No rows.` A day with no data still renders all eight sections.

## Report format

The layout is fixed in [`bot/lib/pdf.ts`](bot/lib/pdf.ts) and [`bot/lib/theme.ts`](bot/lib/theme.ts). Every report has the same parts:

- **Cover page.** The report title, `Grok Build FinOps`, the report date written out, and the results for that day: turn spend, session spend, average cost per turn and per session, failure spend, in-progress to failure cost, and the highest spending turn and session. Below that are the top model, category, and team, and a contents list with the page of each section.
- **Header on every page.** A small SpaceX logo on the left. The report title, `Grok Build FinOps Daily Report`, the report date, and the business name on the right.
- **Sections.** The eight sections above, in order. Each has a table and a captioned bar chart.
- **Footer on every page.** The business name, the report date, the data source, and `Page N of M`.

The report prints a business by name, not by id. `businessLabel` in [`bot/lib/theme.ts`](bot/lib/theme.ts) maps the id `cursor` to `Grok Build`, in the PDF and in the Slack message. An id with no entry there prints as it is. The id still filters the rows and names the stored files, so `FINOPS_ANALYSIS_BOT_BUSINESS_ID` and the sample rows keep `cursor`.

Text is fitted to its box. A name or id that is too wide is cut and ends with `...`. A number is never cut, because a cut amount reads as a smaller one: it is set in a smaller size until it fits. The PDF uses the built-in Helvetica font, which draws ASCII and Latin-1 only, so any other character, such as CJK or emoji, prints as `?`.

The committed reports under `examples/` are the reference for this format:

| Example | Report date | What it shows |
| --- | --- | --- |
| [`standard-day`](examples/standard-day/report.pdf) | 2026-11-29 | A typical day: 9 turns in 5 sessions |
| [`high-volume-day`](examples/high-volume-day/report.pdf) | 2026-11-27 | 48 turns in 16 sessions, a table that runs over a page, four-figure totals |
| [`no-activity-day`](examples/no-activity-day/report.pdf) | 2026-11-28 | No runs: zero totals and empty tables |

Each folder holds `report.pdf`, one `page-N.png` per page, and the `highlights.txt` posted with it. Each date is read from `sample-data/` through the same query scripts the tools run, so `build_daily_report` for that date returns the committed PDF's hash.

Regenerate all three after a change to the renderer, the theme, or the sample data. This needs `pdftoppm`:

```bash
pnpm report:examples
```

The logo is drawn from vector outlines in [`bot/lib/logo.ts`](bot/lib/logo.ts), so the PDF needs no image file. To use another mark, replace the outlines there.

## Spend rules

These are applied in [`bot/lib/metrics.ts`](bot/lib/metrics.ts) and [`bot/lib/money.ts`](bot/lib/money.ts).

- **Turn cost is the spend total.** Session cost comes from session rows and is shown beside turn cost. It is never added to it.
- **Tool-call cost is not added to turn cost.** It is reported in its own section.
- **A failed turn** has `outcome = failure`. **A failed session** has `outcome = failure` on the session row.
- **A ticket is in-progress to failure** when that UTC day has both a turn with `ticket_status = in_progress` and a turn with `outcome = failure` or `ticket_status = failed`. The cost is every turn on that ticket that day.
- **Feature and bugfix spend** count only turns whose category is `feature` or `bugfix`.
- **Money is integer cents.** Each cost is read as a decimal string and rounded half up to cents before any sum, so `1.005` is 101 cents. No floating point is used. Dollar amounts print with thousands separators, such as `$1,527.78`.
- **Averages** have four decimals, rounded half up. **Shares** have one decimal, rounded half up. With zero rows they print `$0.0000` and `0.0%`.
- **The share in a table** is the share of that table's total, not of turn spend. The failure share is the share of turn spend.
- **Order** is spend descending, then key ascending. The highest turn and session break ties by id ascending.

The sample day shows the ticket rule. T-200 and T-400 each have an in-progress turn and a failed turn, so they count ($9.50 and $6.00). T-300 has only in-progress turns, so it does not.

The PDF has no compression and fixed metadata. Its creation date is 20:00 UTC on the report date, not the time of the run. That is why a second render of the same rows has the same hash.

## Slack message

The message is [`templates/slack-highlights.txt`](templates/slack-highlights.txt) with each placeholder replaced by a computed value:

```text
FinOps daily · {report_date} UTC · {business_id}
Turns {turn_count} · sessions {session_count}
Turn spend {turn_spend} · avg turn {avg_turn_cost} · avg session {avg_session_cost}
Highest turn {highest_turn_id} {highest_turn_cost} ({highest_turn_model})
Highest session {highest_session_id} {highest_session_cost}
Turn failures {failure_spend} ({failure_share} of turn spend)
Top team {top_team} {top_team_cost}
In-progress to failure {ticket_failure_spend} across {ticket_failure_count} tickets
PDF attached.
```

For the sample day it is [`examples/standard-day/highlights.txt`](examples/standard-day/highlights.txt):

```text
FinOps daily · 2026-11-29 UTC · Grok Build
Turns 9 · sessions 5
Turn spend $22.15 · avg turn $2.4611 · avg session $4.4300
Highest turn turn_0004 $6.50 (grok-4.7)
Highest session ses_0002 $9.50
Turn failures $10.50 (47.4% of turn spend)
Top team agents $9.50
In-progress to failure $15.50 across 2 tickets
PDF attached.
```

| Placeholder | Value |
| --- | --- |
| `report_date` | The report date, `YYYY-MM-DD` |
| `business_id` | The business the rows were filtered by, by the name the report prints for its id. The sample id `cursor` prints as `Grok Build` |
| `turn_count` | Number of turn rows |
| `session_count` | Number of session rows |
| `turn_spend` | Sum of turn cost |
| `avg_turn_cost` | Turn spend divided by turn count |
| `avg_session_cost` | Session spend divided by session count |
| `highest_turn_id` | Id of the most expensive turn, or `none` |
| `highest_turn_cost` | Its cost |
| `highest_turn_model` | Its model, or `none` |
| `highest_session_id` | Id of the most expensive session, or `none` |
| `highest_session_cost` | Its cost |
| `failure_spend` | Sum of failed turn cost |
| `failure_share` | Failed turn cost as a share of turn spend |
| `top_team` | Team with the most turn spend, or `none` |
| `top_team_cost` | Its turn spend |
| `ticket_failure_spend` | Cost of in-progress to failure tickets |
| `ticket_failure_count` | Number of those tickets |

A placeholder that is not in this list fails the run. So does a brace left in the text after filling.

The PDF is uploaded with Slack's external upload flow: `files.getUploadURLExternal`, a POST of the bytes, then `files.completeUploadExternal` with the channel id and the message. The file is named `grok-build-finops-<reportDate>.pdf` and titled `Grok Build FinOps daily <reportDate>`.

## Assumed schema

The real Supabase shape is unknown. Physical table and column names live only in [`schema/assumed-schema.ts`](schema/assumed-schema.ts). The query scripts read them from there.

### `otel_turn_run`

One row per agent turn.

| Column | Assumed type | Meaning |
| --- | --- | --- |
| `turn_id` | `text primary key` | Turn id |
| `session_id` | `text not null` | Session the turn belongs to |
| `business_id` | `text not null` | Business filter |
| `started_at` | `timestamptz not null` | Decides which UTC day the turn is in |
| `model` | `text not null` | Model name |
| `input_tokens` | `integer not null` | Input tokens |
| `output_tokens` | `integer not null` | Output tokens |
| `cost_usd` | `numeric(14, 6) not null` | Turn cost in USD |
| `team` | `text not null` | Owning team |
| `category` | `text not null` | Kind of work |
| `feature_key` | `text` | Set only when category is `feature` |
| `bugfix_key` | `text` | Set only when category is `bugfix` |
| `ticket_id` | `text` | Ticket, or null |
| `ticket_status` | `text` | Ticket status at that turn, or null |
| `outcome` | `text not null` | Turn result |
| `tool_calls` | `jsonb not null` | Array of tool calls |

### `otel_session_run`

One row per agent session.

| Column | Assumed type | Meaning |
| --- | --- | --- |
| `session_id` | `text primary key` | Session id |
| `business_id` | `text not null` | Business filter |
| `started_at` | `timestamptz not null` | Decides which UTC day the session is in |
| `model` | `text not null` | Model name |
| `cost_usd` | `numeric(14, 6) not null` | Session cost in USD |
| `team` | `text not null` | Owning team |
| `outcome` | `text not null` | Session result |
| `turn_count` | `integer not null` | Turns in the session |
| `ticket_id` | `text` | Ticket, or null |
| `ticket_status` | `text` | Ticket status, or null |

### Allowed values

- `category`: `feature`, `bugfix`, `investigation`, `other`
- `outcome`: `success`, `failure`
- `ticket_status`: `in_progress`, `failed`, `done`, `cancelled`, or null
- `tool_calls`: a JSON array of `{ "name", "cost_usd", "outcome" }`, where the tool outcome is `success` or `failure`

### Row rules

[`bot/lib/rows.ts`](bot/lib/rows.ts) checks every row. A row that breaks a rule fails the run. It is not skipped, so a wrong total is never posted.

- Text columns marked `not null` must be non-empty. Token and turn counts must be integers.
- Costs, token counts, and turn counts must not be negative. This includes the cost of each tool call.
- A `turn_id` or `session_id` appears once in the report day. A repeated row would be counted twice.
- `category = feature` requires `feature_key`, and `feature_key` is only valid for that category. The same holds for `bugfix` and `bugfix_key`.
- `ticket_id` and `ticket_status` are both set or both null.
- `tool_calls` is an array, or a string holding a JSON array.
- The report window is the UTC day on `started_at`, from 00:00:00Z inclusive to the next midnight exclusive.

### Sample data

[`sample-data/day.json`](sample-data/day.json) holds one day, 2026-11-29, for business `cursor`: 9 turns and 5 sessions across three teams and three models. It uses the logical column names above.

[`sample-data/seed.sql`](sample-data/seed.sql) is generated from that file plus the schema. It creates both tables and inserts the sample rows. Load it into a scratch database only. The agent never runs it.

[`sample-data/high-volume-day.json`](sample-data/high-volume-day.json) holds a second day, 2026-11-27, for the same business: 48 turns and 16 sessions across six teams and five models. The sample source reads both files. This one is not part of the seed.

## Remap the schema

Edit `name`, and `ddl` if the type differs, in `schema/assumed-schema.ts`. The SQL in `scripts/query-turns.ts` and `scripts/query-sessions.ts` interpolates those identifiers. Logical aliases such as `cost_usd` stay as they are.

```ts
costUsd: { name: "spend_usd", ddl: "numeric(14, 6) not null" },
```

That becomes `spend_usd::text as cost_usd` in the turn query. Do not paste physical names into the scripts.

- A table or column name must match `^[a-z_][a-z0-9_]*$`. A schema-qualified or quoted mixed-case name is refused. Expose such a table through a view with plain names.
- If a source column cannot cast to the existing target (`::text`, `::int`, `::timestamptz`, `::jsonb`), change that cast in the script.
- If the source has different values, such as another word for `failure`, map them in a view. The value lists in `schema/assumed-schema.ts` are what the row parser accepts.

Regenerate the scratch seed after a rename, then update the column tables in this README:

```bash
npx tsx scripts/render-seed.ts
```

## Tools

Each tool takes `{ "reportDate": "YYYY-MM-DD" }` and nothing else. The date must be a real calendar day.

| Tool | Effect | What it does | Returns |
| --- | --- | --- | --- |
| `load_turn_runs` | `read` | Runs `scripts/query-turns.ts` | `reportDate`, `businessId`, `source`, `rowCount`, `totalCostUsd`, `contentSha256` |
| `load_session_runs` | `read` | Runs `scripts/query-sessions.ts` | The same fields for sessions |
| `build_daily_report` | `idempotent` | Queries again, renders the PDF and highlights, stores both | `pdfSha256`, `pdfBytes`, `highlights`, `sectionOrder`, plus the date, business, and source |
| `post_daily_report` | `idempotent` | Queries and renders again, stores both, then posts to Slack when delivery is `slack` | `delivered`, `highlights`, `pdfSha256`, `pdfBytes`, plus the date and business |

`delivered` is `slack` after a post, `file` when delivery is `file`, and `deduped` when that PDF was already posted.

- **Stored files.** Both report tools write `<businessId>/<reportDate>.pdf` and `<businessId>/<reportDate>.highlights.txt` to agent files, in the deployment scope under partition `finops`.
- **No double post.** After a Slack post, the PDF hash is stored under the key `finops:<businessId>:<reportDate>`. A later call with the same hash returns `deduped`. If the day's rows changed, the hash differs and the new PDF is posted.
- **Evals.** In an eval session, [`bot/lib/tool-env.ts`](bot/lib/tool-env.ts) forces the sample file and file delivery, so an eval never calls Supabase or Slack.
- **Dry run.** `build_daily_report` and `post_daily_report` declare a `dryRunResult`, so a dry run returns the result shape with no query, render, or post.
- **Hashes.** `contentSha256` is the SHA-256 of the parsed rows as key-sorted JSON. `pdfSha256` is the SHA-256 of the PDF bytes.

## Schedule

[`bot/schedules/daily-finops.ts`](bot/schedules/daily-finops.ts) is the only trigger. Its name is `daily-finops`.

- The cron is the constant `REPORT_CRON_UTC` in [`bot/lib/config.ts`](bot/lib/config.ts), set to `0 20 * * *`. No environment variable overrides it. Cursor hosting registers schedules at deploy, before any environment value reaches the agent, so change the constant and deploy again.
- Changing the cron changes when the report is posted. It does not change which day is reported: that is always the UTC day before the fire.
- The schedule module reads no environment value when it loads. The tools read their config when they are called.
- The handler uses `callTool`, so no model turn starts and no session is created.
- It stops at the first tool error and throws `<tool> failed: <result>`.
- `agent-sdk dev` does not fire schedules. Dispatch by hand as shown in [Run it locally](#run-it-locally).
- Run schedules in one `serve` process per project. Two processes would both fire.

To rebuild an earlier day, call `post_daily_report` with that `reportDate`.

## Model and instructions

[`bot/agent.ts`](bot/agent.ts) sets the model to `grok-4.7` with `reasoning_effort` `high` and `fast` `true`. The model runs only when a person messages the agent, for example with `agent-sdk run` or `agent-sdk chat`.

[`bot/instructions.md`](bot/instructions.md) is the served prompt. It limits the model to:

- calling the four tools in order with the date the person named
- repeating a tool error unchanged and stopping
- replying with the `highlights` string from `post_daily_report` and no other text

It may not change sections, numbers, the Slack message, the SQL, the schema, or which rows count as failures.

[`AGENTS.md`](AGENTS.md) is for coding agents editing this project. It is not part of the served prompt.

## Safety

- **Read only.** [`bot/lib/db.ts`](bot/lib/db.ts) accepts one `SELECT` or `WITH` statement with no semicolon and no write keyword, and runs it inside `begin read only` with a 30 second statement timeout. Use a database role that can only read the two tables.
- **Parameterized.** The business id and the window bounds are `$1`, `$2`, and `$3`. Identifiers come only from the schema file and are checked against a strict pattern.
- **No leaked URLs.** A Postgres URL in an error message is replaced with `postgresql://redacted` before the error is returned.
- **Secrets.** The tools read the database URL and the Slack token when they run. Neither appears in a tool result. The sample path needs none.
- **No side effects in evals.** Eval sessions cannot reach Supabase or Slack.

## Telemetry (OTLP)

Set `OTEL_EXPORTER_OTLP_ENDPOINT` and the Agent SDK automatically sends traces and token-usage metrics to that OpenTelemetry endpoint. With no endpoint, export stays off. Logs are sent only when `OTEL_LOGS_EXPORTER=otlp` is also set. There is no cost metric, so estimate cost from the token usage. This telemetry is primarily used for downstream analysis, observability, and feeding agents like the FinOps analysis agent.

[`.env.example`](.env.example) includes commented-out OTLP variables (`OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE`, and `OTEL_LOGS_EXPORTER`). [`bot/agent.ts`](bot/agent.ts) declares `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT`, and `OTEL_EXPORTER_OTLP_HEADERS` in `hosting.secretNames`.

On Cursor hosting, set those secrets with `agent-sdk secret set` and add your collector host to `hosting.egressDomains` in `bot/agent.ts` before deploying. To send logs from a hosted agent, also add `OTEL_LOGS_EXPORTER` to `hosting.secretNames` and set it the same way.

## Tests and evals

```bash
pnpm test
```

| File | Covers |
| --- | --- |
| `test/report.test.ts` | Rounding, the previous-day rule, every sample figure, two PDF renders matching byte for byte and matching the committed sample, section order, the cover's results and contents, the logo header and footer on every page, the three committed example reports against a fresh run, the script pipeline against the in-memory render, an empty day, and the Slack upload requests |
| `test/sql.test.ts` | The SQL is parameterized and read only, rows parse with the timestamp and cost values Postgres sends, a renamed column changes only the interpolated name, `seed.sql` matches its generator, a bad timezone or channel value is rejected, and the cron is set only in code |
| `test/agent.test.ts` | Hosted egress lists the Slack hosts and any other entry is an exact `host:port`, and the schedule uses `REPORT_CRON_UTC` |
| `test/report-design.test.ts` | Every report design eval case below, and that each design check fails when its part of the report is broken on purpose |
| `test/readme.test.ts` | This README against the code. See [Keeping this README current](#keeping-this-readme-current) |

The tests use no network, no database, and no Slack token.

```bash
npx agent-sdk eval --dir . --list
npx agent-sdk eval --dir .
```

[`evals/smoke.eval.ts`](evals/smoke.eval.ts) sends one message, then checks that the turn succeeded and that the four tools ran in order. It runs a model turn, so it needs `CURSOR_API_KEY`.

### Report design evals

[`evals/report-design/`](evals/report-design/index.eval.ts) checks that the cover, every table, every chart, and every tile is right for each metric, across days of good, missing, distorted, and invalid data. The PDF is rendered in code, so these cases send no model turn and need no Cursor credential.

```bash
pnpm eval:design                                 # every case
npx agent-sdk eval --dir . --tag missing         # one group
npx agent-sdk eval --dir . report-design/distorted-outlier
```

| Group | What must hold |
| --- | --- |
| `correct` | Ordinary days, including the two committed sample days. Every figure, row, total, and bar matches the raw rows |
| `missing` | No turns, no sessions, no failures, or no optional fields. An empty table says "No rows.", has no total row and no chart, and no average divides by zero |
| `distorted` | Valid but extreme rows: one huge outlier, all-zero costs, ties, 90-character names, names Helvetica cannot draw, tables that cross pages, sub-cent costs, nine-figure costs. The layout holds and the figures stay right |
| `malformed` | Invalid rows: a feature with no key, an unknown outcome, a cost of `12,50`, a negative cost, a duplicate turn. The report refuses to render. The error names the rule and, when the row has an id, the row |

Each case that renders is graded in parts, so a failure names the metric it belongs to:

- **One part per report section.** The section has its number, title, and definition. The table has the agreed columns, with numbers right-aligned under their headers. Its rows, order, counts, costs, shares, and total row match figures worked out from the raw rows by [`oracle.ts`](evals/report-design/oracle.ts), which shares no code with `bot/lib`. The chart has its caption. Each bar sits on a full-width track and is in proportion to its amount. A zero amount has no bar and any other amount has a visible one. Failure bars and failure tiles use the failure colour and nothing else does. Tiles show whole figures inside their boxes.
- `cover`: the title, the written date, the facts row, the eight result tiles, the top model, category, and team, and a contents list whose page numbers match where each section starts.
- `structure`: the eight sections appear once each, in order, after the cover.
- `geometry`: nothing sits outside the margins, in the page header, or below the page's bottom limit. No text is wider than its box, and nothing overlaps.
- `pagination`: every page has the logo, the header, and a footer with the data source and `Page N of M`. A table that crosses a page repeats its header row, no heading is left alone at the foot of a page, and a chart that fits on one page is not split.
- `artifact`: two renders give the same bytes, and the rectangles and text read back out of the PDF by [`pdf-reader.ts`](evals/report-design/pdf-reader.ts) match what the renderer recorded.
- `highlights`: the Slack text carries the same figures as the PDF.
- `scenario`: the case's own proof, such as which sections are empty or that a one-cent row kept a 1pt bar.

The checks read `marks`, the list of every rectangle and string that `renderPdf` returns beside the PDF. The section order, titles, table columns, and chart captions they expect are written out in [`checks.ts`](evals/report-design/checks.ts), not read from `bot/lib/theme.ts`. A deliberate design change therefore fails these evals until the contract there is updated in the same change.

To add a case, append to `renderCases` or `rejectCases` in [`cases.ts`](evals/report-design/cases.ts). A render case lists its raw rows and the sections that must be empty. The expected figures are computed from the rows, so there is nothing else to fill in.

## Deploy

Deploys build from a pushed git ref, so commit and push first. Then, from this folder:

```bash
npx agent-sdk login
npx agent-sdk validate --dir .
npx agent-sdk deploy --dir . --dry-run
npx agent-sdk deploy --dir .
```

Set the secrets by name. Pipe the value in so it does not land in shell history:

```bash
printf %s "$FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL" | npx agent-sdk secret set finops-analysis-bot FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL
printf %s "$FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN" | npx agent-sdk secret set finops-analysis-bot FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN
printf %s "$FINOPS_ANALYSIS_BOT_SLACK_CHANNEL" | npx agent-sdk secret set finops-analysis-bot FINOPS_ANALYSIS_BOT_SLACK_CHANNEL
```

`bot/agent.ts` declares those three secret names and two egress hosts, `slack.com` and `files.slack.com`. A deployed agent can reach no other host, so as shipped it cannot reach your database.

Postgres is raw TCP. Cursor hosting opens raw TCP only for an exact `host:port` entry, and a wildcard host cannot carry a port. Before you deploy against Supabase, add the host and port from your database URL to `SUPABASE_POSTGRES_EGRESS` in `bot/agent.ts`:

```ts
const SUPABASE_POSTGRES_EGRESS: string[] = ["aws-0-eu-west-2.pooler.supabase.com:5432"];
```

`pnpm test` fails if an entry there is not an exact `host:port`. If your team restricts egress, the team allowlist also needs a `CIDR:port` entry that covers that host. The sample data needs no entry.

- With all three secrets set, the source resolves to `supabase` and delivery to `slack`. With none set, the schedule reads the sample file and posts nothing.
- The other variables are not in `secretNames`. To change the business id on hosting, edit its default in `bot/lib/config.ts`, or add the name to `secretNames` and set it like the others.
- To change the hosted posting time, edit `REPORT_CRON_UTC` and deploy again. See [Schedule](#schedule).
- An egress change takes effect only after the next deploy.
- Each deploy replaces the hosted schedules with the ones in `bot/schedules/`.

Manage the deployment at https://cursor.com/dashboard/deployed-agents.

## Change the report

| To change | Edit | Then |
| --- | --- | --- |
| Colours, fonts, page size | `theme` in `bot/lib/theme.ts` | Rebuild the samples |
| The cover, the header, or the footer | `bot/lib/pdf.ts` | Rebuild the samples, update `bot/instructions.md` and [Report format](#report-format) |
| The header logo | The outlines in `bot/lib/logo.ts` | Same as above |
| The report's name, or the name printed for a business id | `title`, `coverTitle`, `documentTitle`, `fileStem`, and `businessLabels` in `bot/lib/theme.ts` | Rebuild the samples, update `bot/instructions.md`, the expected text in `test/report.test.ts`, the contract in `evals/report-design/checks.ts`, and `BUSINESS_LABEL` in `evals/report-design/cases.ts` |
| Section title or definition line | `sections` in `bot/lib/theme.ts` | Rebuild the samples, update `bot/instructions.md` and [Report sections](#report-sections) |
| Add or reorder a section | `sections` in `bot/lib/theme.ts`, the `switch` in `bot/lib/pdf.ts`, and `DailyReport` in `bot/lib/metrics.ts` if it needs a new figure | Same as above |
| Slack wording | `templates/slack-highlights.txt` | Rebuild the samples, update the expected text in `test/report.test.ts` and [Slack message](#slack-message) |
| A new Slack value | `highlightKeys` and `highlightValues` in `bot/lib/highlights.ts` | Same as above |
| What counts as a failure or a ticket failure | `bot/lib/metrics.ts` | Update [Spend rules](#spend-rules), the section definitions, and `bot/instructions.md` |
| Table or column names | `schema/assumed-schema.ts` | See [Remap the schema](#remap-the-schema) |
| Posting time | `REPORT_CRON_UTC` in `bot/lib/config.ts` | Update [Schedule](#schedule) and the at-a-glance table, then deploy again |
| Hosted database host | `SUPABASE_POSTGRES_EGRESS` in `bot/agent.ts` | Deploy again |

Rebuild the samples with `pnpm report:examples` and commit the files in `examples/`. `pnpm test` compares each rendered PDF with the committed one, so a layout change fails until the samples are rebuilt.

A change to a section title, a table column, a chart caption, the cover, or the page header and footer also fails the [report design evals](#report-design-evals). Update the contract at the top of `evals/report-design/checks.ts` to match, then run `pnpm eval:design`.

Keep rendering in code. Do not move numbers, charts, or the Slack text into the model prompt.

## Troubleshooting

Errors raised by this project:

| Message contains | Cause and fix |
| --- | --- |
| `must be UTC. Agent SDK cron runs in UTC.` | `FINOPS_ANALYSIS_BOT_TIMEZONE` is not `UTC`, `GMT`, or `Etc/UTC`. Remove it or set `UTC` |
| `must be a Slack channel ID such as C0123ABCDEF.` | The channel is a `#name`. Use the id from the channel's details in Slack |
| `are required when DELIVERY is slack.` | Delivery is `slack` but the token or channel is missing |
| `is required when DATA_SOURCE is supabase.` | The source is `supabase` but the database URL is unset |
| `reportDate is not a real UTC day` | The date does not exist, such as `2026-02-30` |
| `Refusing unsafe SQL identifier` | A name in `schema/assumed-schema.ts` is not lowercase snake case. See [Remap the schema](#remap-the-schema) |
| `Report SQL must be a single SELECT or WITH query.` | A query script was edited into something other than one read statement |
| `category feature requires feature_key` | A turn row has category `feature` and no feature key. Fix the row or map it in a view |
| `ticket_id and ticket_status must both be set or both be null` | A row has one without the other |
| `must not be negative. Got` | A cost, a token count, or a turn count is below zero. The message names the row and the column. Fix the row or map it in a view |
| `Each row must appear once in the report day.` | Two rows share a `turn_id` or a `session_id`, often from a join that fans out. Deduplicate in a view |
| `Unknown highlights placeholder` | The Slack template names a value that `bot/lib/highlights.ts` does not compute |
| `Two report runs produced different output.` | A render depends on something other than the rows, such as the clock. Remove that input |
| `Slack file upload failed with HTTP` | The upload POST was refused. Check egress to `files.slack.com` |

Other things you may see:

- **`validate` passes but a tool fails on config.** Config is read when a tool runs, not when the project loads. A bad value shows up as `Tool "<name>" failed:` followed by one of the messages above. Fix the variable named in the message.
- **A hosted run cannot connect to the database.** The host and port from your database URL are not in `SUPABASE_POSTGRES_EGRESS`, or the agent was not deployed again after the change. See [Deploy](#deploy).
- **`spawnSync pdftoppm ENOENT`** from `pnpm report:sample` or `pnpm report:examples`. Poppler is not installed. The first PDF and its highlights were already written. Install Poppler, or use the command without `--png` in [Run the checks](#run-the-checks).
- **`Slack files.completeUploadExternal failed: not_in_channel.`** Invite the bot to the channel. `missing_scope` means the token lacks `files:write`.
- **A report with zero turns.** No rows matched the business id and the UTC day. Check `FINOPS_ANALYSIS_BOT_BUSINESS_ID`, and that the `source` in the tool result is the one you expect.
- **`delivered` is `file` when you expected Slack.** The token or channel is unset, or `FINOPS_ANALYSIS_BOT_DELIVERY=file` is set.
- **The sample PDF test fails after an edit.** The layout changed. Rebuild the samples and commit them.

## Layout

```text
agent-sdk/finops-analysis-bot/
├── .env.example                      every variable, with placeholders
├── .gitignore                        local state and env files
├── AGENTS.md                         notes for coding agents editing this project
├── README.md                         this file
├── package.json                      scripts and dependencies
├── pnpm-lock.yaml                    locked versions
├── tsconfig.json                     typecheck settings
├── bot/                              the agent: prompt, schedule, tools, and shared code
│   ├── agent.ts                      model, egress hosts, secret names, the hosted database host
│   ├── instructions.md               served prompt: what the model may and may not do
│   ├── schedules/                    the one cron trigger
│   │   └── daily-finops.ts           the cron trigger; calls the four tools, no model turn
│   ├── tools/                        the four tools, one file each; the filename is the tool name
│   │   ├── load_turn_runs.ts         summary of the day's turn rows
│   │   ├── load_session_runs.ts      summary of the day's session rows
│   │   ├── build_daily_report.ts     render and store the PDF and highlights
│   │   └── post_daily_report.ts      render, store, post to Slack, skip a repeat
│   └── lib/                          shared code, never discovered as tools
│       ├── config.ts                 reads and validates the environment; holds the cron constant
│       ├── dates.ts                  UTC day window, the previous-day rule, date labels
│       ├── db.ts                     read-only Postgres client and SQL guard
│       ├── hash.ts                   key-sorted JSON and SHA-256
│       ├── highlights.ts             fills the Slack template from the report
│       ├── logo.ts                   header logo as vector outlines
│       ├── metrics.ts                computes the DailyReport object
│       ├── money.ts                  integer-cent parsing and formatting
│       ├── paths.ts                  project root and direct-run check
│       ├── pdf.ts                    draws the PDF from the report and records what it drew
│       ├── pipeline.ts               query, compute, render: used by tools and scripts
│       ├── rows.ts                   strict parsing of turn and session rows
│       ├── run-script.ts             runs a query script as a child process
│       ├── sample.ts                 reads and filters the sample files
│       ├── slack.ts                  Slack external file upload
│       ├── theme.ts                  page, fonts, colours, and the section list
│       └── tool-env.ts               forces sample data and file delivery in evals
├── schema/                           the physical table and column names
│   └── assumed-schema.ts             the only physical table and column names
├── scripts/                          query scripts run as child processes, and local build scripts
│   ├── query-turns.ts                read-only turn SQL
│   ├── query-sessions.ts             read-only session SQL
│   ├── run-report.ts                 builds the report locally, twice, and compares
│   ├── render-examples.ts            rebuilds the three reports in examples/
│   └── render-seed.ts                writes sample-data/seed.sql
├── templates/                        the Slack message template
│   └── slack-highlights.txt          the Slack template
├── sample-data/                      sample rows and the scratch seed
│   ├── day.json                      sample rows for 2026-11-29
│   ├── high-volume-day.json          sample rows for 2026-11-27
│   └── seed.sql                      generated scratch-database seed
├── examples/                         committed reference reports
│   ├── standard-day/                 report.pdf, highlights.txt, page-1 to page-4 png: a typical day
│   ├── high-volume-day/              report.pdf, highlights.txt, page-1 to page-5 png: a busy day
│   └── no-activity-day/              report.pdf, highlights.txt, page-1 to page-3 png: a day with no runs
├── test/                             offline tests, including this README's
│   ├── agent.test.ts                 egress entries and the schedule cron
│   ├── readme.test.ts                this README against the code
│   ├── report-design.test.ts         design cases, and that each check catches its fault
│   ├── report.test.ts                figures, rendering, Slack upload
│   └── sql.test.ts                   SQL, seed, and config guards
└── evals/                            eval settings, the smoke eval, and the report design evals
    ├── evals.config.ts               eval settings
    ├── smoke.eval.ts                 the tools run in order
    └── report-design/                design cases, checks, and the PDF reader
        ├── cases.ts                  design eval cases: correct, missing, distorted, malformed
        ├── checks.ts                 the design contract and the checks for each part
        ├── index.eval.ts             one eval case per design case
        ├── layout.ts                 groups the renderer's marks into cover and sections
        ├── oracle.ts                 expected figures from raw rows, sharing no code with bot/lib
        └── pdf-reader.ts             reads rectangles and text back out of the PDF bytes
```

The three folders under `examples/` are listed as one line each. Each holds `report.pdf`, `highlights.txt`, and one `page-N.png` per page.

## Dependencies

The scaffold ships with `@grok/agent-sdk` and `zod`. This template adds three packages it cannot work without.

| Package | Version | Why |
| --- | --- | --- |
| `@grok/agent-sdk` | `^0.7.4` | Runtime and CLI |
| `zod` | `^4.6.5` | Tool input schemas |
| `pdfkit` | `^0.17.2` | Draws the PDF in code, so no model or browser is in the render path |
| `pg` | `^8.16.3` | Postgres client for the read-only Supabase queries |
| `tsx` | `^4.21.0` | Runs the TypeScript query scripts as child processes, and the tests |

`typescript` and the `@types` packages are development only.

## Keeping this README current

This README is part of the template. A change to the agent updates it in the same pull request.

`pnpm test` runs [`test/readme.test.ts`](test/readme.test.ts), which reads this file and fails when it disagrees with the code:

- the [Configure the agent](#configure-the-agent) table against the variables `bot/lib/config.ts` reads, their defaults, and `.env.example`
- the [Tools](#tools) table against the files in `bot/tools/` and each tool's `effect`
- the [Report sections](#report-sections) table against `sections` in `bot/lib/theme.ts`
- the [Assumed schema](#assumed-schema) tables and allowed values against `schema/assumed-schema.ts`
- the [Slack message](#slack-message) template, sample, and placeholder list against the files and `highlightKeys`
- the [Layout](#layout) tree against the files on disk, in both directions, with one line per file and `examples/` folders as one line each
- the [How it works](#how-it-works) diagram against the code: the schedule file and cron, the four tools in the order the schedule calls them, every file path it names, and the model-free legend
- the order of the main sections, which follows the README of the CI remediation agent: how it works, run the checks, configure, the domain sections, tools, safety, evals, deploy, then the layout
- the [Dependencies](#dependencies) table against `package.json`, plus every `pnpm` script named here
- the model, the HTTPS egress hosts, and the secret names against `bot/agent.ts`
- the cron in [At a glance](#at-a-glance) and [Schedule](#schedule) against `REPORT_CRON_UTC`
- each message in the [Troubleshooting](#troubleshooting) table against the source
- every relative link and image

The test cannot check prose. When behaviour changes, also read [How it works](#how-it-works), [Spend rules](#spend-rules), and [Change the report](#change-the-report), and rerun any command whose output is quoted here.
