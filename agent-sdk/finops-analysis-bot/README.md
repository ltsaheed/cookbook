# FinOps analysis bot

A scheduled [Agent SDK](https://cursor.com/docs/agent-sdk) agent. Every day at 20:00 UTC it reads one complete UTC day of Cursor agent turn runs and session runs and posts a report to Slack: one short parent message with the headline figures, then six replies in its thread, each with a PNG chart.

The charts and the Slack text are rendered in code from one computed report object. The same rows always produce the same charts and the same messages. The model does not choose numbers, colours, section order, or wording.

![Failures and top tickets chart of the sample report](examples/standard-day/04-failures-and-tickets.png)

This is one of the six charts in [`examples/standard-day`](examples/standard-day). They are built from [`sample-data/day.json`](sample-data/day.json) and need no Supabase URL and no Slack token. [Report format](#report-format) describes the charts and lists two more reference reports.

Everything lives in one standalone agent project:

- [`bot`](bot) holds the agent definition and prompt, the one schedule, the four tools, and the shared code: config, row parsing, metrics, the chart renderer, the Slack text and posting, and the read-only database client.
- [`scripts`](scripts) and [`schema`](schema) hold the three read-only SQL query scripts and the only file that names physical tables and columns.
- [`templates`](templates) holds the Slack message template.
- [`sample-data`](sample-data) and [`examples`](examples) hold the sample rows and the committed reference reports built from them.
- [`test`](test) holds fast offline tests, including the one that checks this README against the code.
- [`evals`](evals) holds the one-message smoke eval and the report design evals, which grade every part of the rendered thread.

> **Status.** Checked offline by the type check, the unit tests, the design evals, and `agent-sdk validate`. No test calls a live database or Slack workspace: the SQL is checked as text, and Slack posting against recorded requests. Start with `FINOPS_ANALYSIS_BOT_DELIVERY=file` and compare the charts with the samples before you turn on Slack.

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
- [Feedback](#feedback)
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
| Input | Turn runs and session runs for one business id, plus turn spend for the six days before, from Supabase Postgres or the sample file |
| Output | A six-line parent message and six PNG charts, stored in agent files and posted to one Slack channel as a thread |
| Model use | None on the schedule. The handler calls the four tools itself |
| Database access | Three parameterized `SELECT` statements inside `begin read only` |
| Slack | Posts the report, then collects [feedback](#feedback) on it. A Slack message never starts a report or the model |
| State | The report hash, the thread `ts`, and the posted sections per business and day, so the same report is not posted twice |
| Not built | A page view, answering questions in Slack, and alerts. A page view would render the same report object |

## How it works

```mermaid
flowchart TD
  S["Schedule<br/>bot/schedules/daily-finops.ts<br/>cron 0 20 * * * UTC"] -->|"reportDate = previous UTC day"| L["Load rows<br/>load_turn_runs, load_session_runs"]
  L --> Q["scripts/query-turns.ts<br/>scripts/query-sessions.ts<br/>scripts/query-daily-spend.ts"]
  Q -->|"source sample"| J[("sample-data/*.json")]
  Q -->|"source supabase, read only"| DB[("Postgres")]
  Q --> R["bot/lib/rows.ts<br/>strict rows, costs in integer cents"]
  R --> B["Build report<br/>build_daily_report"]
  B --> M["bot/lib/metrics.ts<br/>one report object"]
  M --> H["bot/lib/highlights.ts<br/>parent message"]
  M --> C["bot/lib/sections.ts<br/>six sections: reply text and chart data"]
  C --> G["bot/lib/chart-svg.ts, bot/lib/chart-png.ts<br/>SVG, then PNG"]
  G --> F["Agent files<br/>businessId/reportDate.highlights.txt<br/>businessId/reportDate/*.png"]
  H --> F
  F --> O["Post<br/>post_daily_report"]
  O -->|"delivery file"| E1["Stop: files only"]
  O -->|"report hash already posted"| E2["deduped: no Slack call"]
  O -->|"delivery slack, new hash"| PM["chat.postMessage<br/>parent message, returns ts"]
  PM -->|"thread_ts = ts"| UP["files.getUploadURLExternal<br/>files.completeUploadExternal<br/>once per chart"]
  PM --> SL[("Slack channel")]
  UP --> SL
  MODEL["Model grok-4.7<br/>bot/instructions.md"] -.->|"only when a person messages the agent<br/>calls the same four tools"| L

  classDef code fill:#e6f4ea,stroke:#1e7e34,color:#111
  classDef ext fill:#eceff1,stroke:#607d8b,color:#111
  classDef model fill:#fff3e0,stroke:#e65100,stroke-dasharray:4 3,color:#111
  class S,L,Q,R,B,M,H,C,G,F,O,E1,E2,PM,UP code
  class J,DB,SL ext
  class MODEL model
```

Green boxes are deterministic code with no model: the schedule, the tools, the row checks, the metrics, the charts, and the Slack text. Grey boxes are the data and Slack. The dashed box is the model, which is off the scheduled path. A person can start it with `agent-sdk run` or `agent-sdk chat`, and it can only call the same four tools. Build and post each re-run the query and the render, which the diagram shows once.

1. The schedule fires and computes `reportDate` as the previous UTC day.
2. It calls `load_turn_runs`, then `load_session_runs`. Each runs its query script as a child process and returns a row count, a total, and a hash of the rows. Rows never pass through the model.
3. It calls `build_daily_report`. This queries again, adds the turn spend of the six days before, computes one `IDailyReport`, renders the parent message and the charts from it, and stores them in agent files.
4. It calls `post_daily_report`. This recomputes the same artifacts from a fresh query, stores them, posts the parent message, and uploads each chart as a reply in its thread. If that day's report hash was already posted, it returns `deduped` and does not call Slack.
5. If any tool returns an error, the handler throws and the run fails. An error before step 4 posts nothing. If Slack fails partway through a thread, the next run for that date posts only the missing replies, in the same thread.

Four design boundaries carry the architecture:

1. **No model on the schedule.** [`bot/schedules/daily-finops.ts`](bot/schedules/daily-finops.ts) calls the four tools with `callTool`, so no model turn starts and no session is created. The model is only reachable by a person, and its [instructions](bot/instructions.md) keep it to those tools.
2. **One report object feeds everything.** [`bot/lib/metrics.ts`](bot/lib/metrics.ts) computes a single `IDailyReport`. [`bot/lib/highlights.ts`](bot/lib/highlights.ts) and [`bot/lib/sections.ts`](bot/lib/sections.ts) read only that object, so the parent message, the replies, and the charts cannot disagree.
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

- `highlights.txt`, the parent message
- `thread.json`, the text of each reply, its alt text, and the hash of its chart
- `01-spend-by-team.png` to `06-tool-calls.png`, one chart per reply

The command builds the report twice and exits non-zero if the two differ. To write another day or folder, call the script:

```bash
node --import tsx scripts/run-report.ts --date 2026-11-29 --out /tmp/finops-out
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

`tool call` starts a one-off local host. Without `--state-root` its files go to a temporary folder. With it, the charts are in `<state-root>/finops-analysis-bot/files/deployment/finops/<businessId>/<reportDate>/`, next to `<reportDate>.highlights.txt`.

### Fire the schedule by hand

`pnpm dev` serves the agent on port 3000 with the cron runner off. Dispatch the schedule from a second terminal:

```bash
pnpm dev
curl -X POST http://127.0.0.1:3000/finops-analysis-bot/v1/dev/schedules/daily-finops
```

The response is `{"scheduleId":"daily-finops","sessionIds":[]}`, and the server log shows the four tools in order. The dispatch always reports the previous UTC day, so it finds sample rows only when run on 2026-11-30 or 2026-11-28 UTC. On other days it produces a report with no turns that day. The dev server keeps its state in `.agent-serve/`, which is ignored by git.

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

Leave `FINOPS_ANALYSIS_BOT_DELIVERY=file` until the charts look right. With `slack`, a `post_daily_report` call posts to the channel.

## Configure the agent

Every variable is read in [`bot/lib/config.ts`](bot/lib/config.ts). [`.env.example`](.env.example) lists them. Never commit real tokens.

Copy `.env.example` to `.env.local` for local runs. `agent-sdk dev` and `agent-sdk serve` load that file. `agent-sdk tool call` and the scripts do not read it. Start those with `node --env-file=.env.local`, as shown in [Run against a real database](#run-against-a-real-database), or export the values in your shell first.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL` | unset | Read-only Postgres URL. Include `sslmode=require` for Supabase. Required when the source is `supabase` |
| `FINOPS_ANALYSIS_BOT_BUSINESS_ID` | `cursor` | Business filter on every query |
| `FINOPS_ANALYSIS_BOT_DATA_SOURCE` | `supabase` when the URL is set, else `sample` | `sample` reads the JSON files in `sample-data/`. `supabase` queries the database |
| `FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN` | unset | Bot token, used to post the message, upload the charts, and handle [feedback](#feedback) |
| `FINOPS_ANALYSIS_BOT_SLACK_APP_TOKEN` | unset | Lets an agent you run yourself receive feedback from Slack. Not needed on Cursor hosting. See [Feedback](#feedback) |
| `FINOPS_ANALYSIS_BOT_SLACK_CHANNEL` | unset | Channel id such as `C0123ABCDEF`. A `#name` is rejected |
| `FINOPS_ANALYSIS_BOT_DELIVERY` | `slack` when the token and channel are both set, else `file` | `file` stores the message and charts and stops. `slack` also posts it |
| `FINOPS_ANALYSIS_BOT_TIMEZONE` | `UTC` | Must be `UTC`, `GMT`, or `Etc/UTC` |

Agent SDK evaluates schedule cron in UTC. A non-UTC timezone is rejected so the report day cannot drift.

The cron is not an environment value. It is the constant `REPORT_CRON_UTC` in `bot/lib/config.ts`. See [Schedule](#schedule).

The Slack bot needs the `chat:write` scope for the parent message and `files:write` for the charts, and must be a member of the channel.

## Report sections

The order, ids, and titles are fixed in [`bot/lib/theme.ts`](bot/lib/theme.ts). Each section is one reply in the thread. What each one shows and says is in [`bot/lib/sections.ts`](bot/lib/sections.ts).

| # | Title | Id | Contents |
| --- | --- | --- | --- |
| 1 | Spend by team | `spend_by_team` | Turn cost by team |
| 2 | Spend by model | `spend_by_model` | Turn cost by model. The reply adds the average and highest turn, the token totals, and the average, total, and highest session cost |
| 3 | Spend by work type | `spend_by_work_type` | Three panels: turn cost by category, by feature, and by bugfix |
| 4 | Failures and top tickets | `failures_and_tickets` | Three panels: successful against failed turn spend, the costliest failed turns, and the tickets that went from in progress to failure |
| 5 | Daily trend | `daily_trend` | Turn spend per UTC day for the report day and the six days before, split into successful and failed |
| 6 | Tool call breakdown | `tool_calls` | Recorded tool-call cost by tool name |

A panel with no rows says so in words and draws no bar. A day with no data still posts all six replies.

## Report format

Every chart is drawn as SVG in [`bot/lib/chart-svg.ts`](bot/lib/chart-svg.ts) and turned into a PNG in process by [`bot/lib/chart-png.ts`](bot/lib/chart-png.ts). No browser is involved. Colours and sizes are in [`bot/lib/theme.ts`](bot/lib/theme.ts).

- **Header.** The section title, the report date with the business name, and the chart's total on the right.
- **Bars.** One row each, with the name, a bar, the amount, and the share. The largest amount fills the track. A small amount keeps a visible bar and a zero amount has none.
- **Columns.** The daily trend stacks failed spend on successful spend. The report day's label is bold.
- **Colour.** Blue is ordinary spend, red is failed spend, grey is an `others` row. All text has a contrast ratio of at least 4.5 on white.
- **Long lists.** A section with one panel shows 10 rows and a section with three panels shows 5 rows each. The rest are summed in one `N others` row, so the bars still add up to the total. A single extra row is shown instead of `1 others`.

The report prints a business by name, not by id. `businessLabel` in [`bot/lib/theme.ts`](bot/lib/theme.ts) maps the id `cursor` to `Grok Build`, in the charts and in the parent message. An id with no entry there prints as it is. The id still filters the rows and names the stored files, so `FINOPS_ANALYSIS_BOT_BUSINESS_ID` and the sample rows keep `cursor`.

Text is fitted to its space. A name or id that is too wide is cut and ends with `…`. An amount is never cut, because a cut amount reads as a smaller one: it is set in a smaller size until it fits. The charts use the Inter font that ships with the project, never a system font, so they look the same on every machine. A character Inter cannot draw, such as CJK or emoji, prints as `?` in the chart. The reply text keeps it.

The committed reports under `examples/` are the reference for this format:

| Example | Report date | What it shows |
| --- | --- | --- |
| [`standard-day`](examples/standard-day) | 2026-11-29 | A typical day: 9 turns in 5 sessions |
| [`high-volume-day`](examples/high-volume-day) | 2026-11-27 | 48 turns in 16 sessions, long lists with an `others` row, four-figure totals |
| [`no-activity-day`](examples/no-activity-day) | 2026-11-28 | No runs: zero totals and empty panels |

![Daily trend chart of the busy sample day](examples/high-volume-day/05-daily-trend.png)

Each folder holds `highlights.txt`, `thread.json`, and one PNG per section. Each date is read from `sample-data/` through the same query scripts the tools run.

Regenerate all three after a change to the renderer, the theme, or the sample data:

```bash
pnpm report:examples
```

## Spend rules

These are applied in [`bot/lib/metrics.ts`](bot/lib/metrics.ts) and [`bot/lib/money.ts`](bot/lib/money.ts).

- **Turn cost is the spend total.** Session cost comes from session rows and is shown beside turn cost. It is never added to it.
- **Tool-call cost is not added to turn cost.** It has its own chart.
- **A failed turn** has `outcome = failure`. **A failed session** has `outcome = failure` on the session row.
- **A ticket is in-progress to failure** when that UTC day has both a turn with `ticket_status = in_progress` and a turn with `outcome = failure` or `ticket_status = failed`. The cost is every turn on that ticket that day.
- **Feature and bugfix spend** count only turns whose category is `feature` or `bugfix`.
- **Money is integer cents.** Each cost is read as a decimal string and rounded half up to cents before any sum, so `1.005` is 101 cents. No floating point is used. Dollar amounts print with thousands separators, such as `$1,527.78`.
- **Averages** have four decimals, rounded half up. **Shares** have one decimal, rounded half up. With zero rows they print `$0.0000` and `0.0%`.
- **The share beside a bar** is the share of that panel's total. The failure share is the share of turn spend.
- **The trend** takes the report day from the same turn rows as the rest of the report. The six earlier days come from their own query, which rounds each cost to cents before it sums. A day with no turns is zero.
- **Order** is spend descending, then key ascending. The highest turn and session break ties by id ascending.

The sample day shows the ticket rule. T-200 and T-400 each have an in-progress turn and a failed turn, so they count ($9.50 and $6.00). T-300 has only in-progress turns, so it does not.

A report's hash covers every posted text and every chart's SVG. PNG bytes are left out, because the same chart can compress to different bytes on another type of CPU. No clock or run id is in the report, so a second run over the same rows has the same hash.

## Slack message

The parent message is [`templates/slack-highlights.txt`](templates/slack-highlights.txt) with each placeholder replaced by a computed value:

```text
*FinOps Report - {report_date}* ({business_id}, UTC day)
Total spend: {turn_spend} across {turn_count} turns and {session_count} sessions
Failed spend: {failure_spend} ({failure_share} of total)
Top team: {top_team} {top_team_cost} ({top_team_share} of total)
Top anomaly: {top_anomaly}
Charts are in this thread.
```

For the sample day it is [`examples/standard-day/highlights.txt`](examples/standard-day/highlights.txt):

```text
*FinOps Report - 2026-11-29* (Grok Build, UTC day)
Total spend: $22.15 across 9 turns and 5 sessions
Failed spend: $10.50 (47.4% of total)
Top team: agents $9.50 (42.9% of total)
Top anomaly: ticket T-200 went from in progress to failure, $9.50 over 2 turns
Charts are in this thread.
```

| Placeholder | Value |
| --- | --- |
| `report_date` | The report date, `YYYY-MM-DD` |
| `business_id` | The business the rows were filtered by, by the name the report prints for its id. The sample id `cursor` prints as `Grok Build` |
| `turn_spend` | Sum of turn cost |
| `turn_count` | Number of turn rows |
| `session_count` | Number of session rows |
| `failure_spend` | Sum of failed turn cost |
| `failure_share` | Failed turn cost as a share of turn spend |
| `top_team` | Team with the most turn spend, or `none` |
| `top_team_cost` | Its turn spend |
| `top_team_share` | Its share of turn spend |
| `top_anomaly` | The costliest ticket that went from in progress to failure. With no such ticket, the costliest failed turn. With neither, `none` |

A placeholder that is not in this list fails the run. So does a brace left in the text after filling.

`post_daily_report` posts this message with `chat.postMessage` and keeps the returned `ts`. Each chart then goes through Slack's external upload flow: `files.getUploadURLExternal`, a POST of the PNG bytes, and `files.completeUploadExternal` with the channel id, that `ts` as `thread_ts`, and the reply text as `initial_comment`. The charts are sent one at a time so the replies keep the section order. Each file is named like `grok-build-finops-<reportDate>-01-spend-by-team.png` and carries alt text with the same facts as the reply.

Names from rows are escaped before they reach Slack, so a team named `<!channel>` notifies no one.

## Feedback

After a report is posted, the agent asks people on Slack to score it out of 10. It also saves what people say and do on the report. A person can read the answers and decide what to improve.

**Feedback does not change the agent by itself.** It is only stored. The model never sees it, and it never changes a prompt, the code, or a later report.

### Who is asked, and when

The agent asks once the parent message and all six charts are in Slack. It does not ask if the report failed, stopped partway, was already posted, or was only saved to files. If a stopped report is finished later, the agent asks then.

| Who started the report | Where the agent asks |
| --- | --- |
| The daily schedule | In the report's thread. Anyone in the channel can answer |
| A person listed in `slackUserIds` | In a direct message to that person. Only they can answer |
| Anyone else | In the report's thread |

`slackUserIds` is empty at first, so every ask goes to the thread until you add someone.

### What the message shows

- the business name and the report date, which is one full UTC day
- the total spend, with the number of turns and sessions
- the failed spend, and its share of the total
- a link to the report
- ten buttons, 1 to 10

### How to answer

1. Click a number. Click another one to change your score.
2. To say more, write a reply:
   - **In the report's thread,** start the reply with `feedback:`, such as `feedback: show the weekly total too`.
   - **In a direct message,** just reply. No special start is needed. Any direct message to the agent in the next 7 days counts too.

The agent confirms each answer. In a thread, only you see the confirmation. Each person's answers are stored separately.

Other replies in the thread are treated as normal conversation. They are saved, but not as an answer, and the agent does not reply to them.

### What is collected without asking

- **Replies** in a report's thread that do not start with `feedback:`.
- **Emoji reactions** on a report's parent message. Reactions on the charts are not collected, and removing a reaction does not remove the record.

This only happens on reports the agent posted in full, in channels it has been added to. Messages from bots and from people outside your Slack workspace are ignored. Later edits and deletions are not tracked.

### How often people are asked

- **Direct messages:** at most one every 24 hours for each person. If a second report comes too soon, the agent skips the ask. It does not ask in the thread instead.
- **Report threads:** at most one ask every 20 hours in each channel. This is a little under a day, so a daily report that starts slightly early still gets one.

The agent never asks the same person, or the same thread, about one report twice. If a message fails to send, it is not sent again.

### Where feedback is stored, and how to export it

Records are kept in the agent's own storage, not in your database. They are not deleted automatically. An agent you host yourself keeps the newest 100,000.

- **From Slack:** a person listed in `exportUserIds` sends the agent `export feedback` as a direct message. The agent sends back a file, `feedback.jsonl`.
- **From an agent on your machine:** keep `pnpm dev` running, then run this in a second terminal:

```bash
pnpm feedback:export --url http://127.0.0.1:3000/finops-analysis-bot
```

Each line of the file is one record. It says which report it is about, who gave the feedback, when, and the score, comment, or emoji. It also has the agent's version, so you can compare scores before and after a change. [`bot/lib/feedback/record.ts`](bot/lib/feedback/record.ts) lists every field.

Records hold Slack member IDs and what people wrote. Email addresses and common kinds of password and key are removed, and comments are cut at 4,000 characters. Keep exports private. Git ignores `feedback*.jsonl`. If you give an export to a model, tell it to treat the comments as data, not as instructions.

### Set up Slack

1. Create the Slack app with `npx agent-sdk slack create --dir .`. Add `--env prod` for the deployed agent. [`slack-manifest.json`](slack-manifest.json) lists the permissions it asks for.
2. Add the app to the report channel.
3. Set the bot token and channel, as shown in [Configure the agent](#configure-the-agent). If you run the agent yourself, also set `FINOPS_ANALYSIS_BOT_SLACK_APP_TOKEN`. Without it, clicks cannot reach the agent, so it posts the report but does not ask.
4. On Cursor hosting, add the report channel's ID to `reportChannelIds`. Without it, the agent may not receive replies in the thread.
5. Change any other setting under `feedbackSettings` in [`bot/lib/config.ts`](bot/lib/config.ts), then deploy or restart.

| Slack permission | Why it is needed |
| --- | --- |
| `chat:write` | Post the report, the ask, and the confirmation |
| `files:write` | Upload the charts and send the export file |
| `im:write`, `im:history` | Send direct messages and read the answers |
| `channels:history`, `groups:history` | Read replies in public and private report channels |
| `app_mentions:read` | Read replies that mention the agent |
| `reactions:read` | See emoji on a report |
| `users:read` | Check that a person belongs to your workspace |
| `assistant:write` | Not used by this feature. Agent SDK requires it in the list |

| Setting | At first | What it does |
| --- | --- | --- |
| `enabled` | `true` | `false` stops asking and stops storing |
| `ask` | every report, 24 hours apart | How often one person gets a direct message. `sampleRate` is the share of reports to ask about, from 0 to 1. `minGapHours` is the shortest gap |
| `threadAsk` | every report, 20 hours apart | The same two values for asks in a channel's report threads |
| `slackUserIds` | empty | Who gets a direct message. Each entry links the ID the agent sees for a person who starts a report to their Slack member ID. On your own machine, the ID is `local` |
| `reportChannelIds` | empty | Up to 10 channels to read replies from. Empty means every channel the agent is in, with the limit in step 4 |
| `exportUserIds` | empty | Slack member IDs that may export every record |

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

[`sample-data/history.json`](sample-data/history.json) holds invented turn spend for 2026-11-21 to 2026-11-26, so the sample trend charts have earlier days to show.

## Remap the schema

Edit `name`, and `ddl` if the type differs, in `schema/assumed-schema.ts`. The SQL in the three `scripts/query-*.ts` files interpolates those identifiers. Logical aliases such as `cost_usd` stay as they are.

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
| `build_daily_report` | `idempotent` | Queries again, renders the parent message and charts, stores them | `reportSha256`, `highlights`, `charts` (section, file name, and size of each), plus the date, business, and source |
| `post_daily_report` | `idempotent` | Queries and renders again, stores the result, then posts the thread when delivery is `slack` | `delivered`, `highlights`, `reportSha256`, `threadTs`, `chartCount`, plus the date and business |

`delivered` is `slack` after a post, `file` when delivery is `file`, and `deduped` when that report was already posted.

- **Stored files.** Both report tools write `<businessId>/<reportDate>.highlights.txt` and `<businessId>/<reportDate>/<chart>.png` to agent files, in the deployment scope under partition `finops`.
- **No double post.** The key `finops:<businessId>:<reportDate>` holds the report hash, the parent message's `ts`, and the sections posted so far. It is saved after every Slack write. A later call with the same hash returns `deduped`. If the day's rows changed, or an earlier day in the trend did, the hash differs and a new thread is posted.
- **A run that stops midway.** The next call with the same hash finds the unfinished thread and posts only the missing charts to it.
- **Evals.** In an eval session, [`bot/lib/tool-env.ts`](bot/lib/tool-env.ts) forces the sample file and file delivery, so an eval never calls Supabase or Slack.
- **Dry run.** `build_daily_report` and `post_daily_report` declare a `dryRunResult`, so a dry run returns the result shape with no query, render, or post.
- **Hashes.** `contentSha256` is the SHA-256 of the parsed rows as key-sorted JSON. `reportSha256` is described under [Spend rules](#spend-rules).

## Schedule

[`bot/schedules/daily-finops.ts`](bot/schedules/daily-finops.ts) is the only trigger. Its name is `daily-finops`.

- The cron is the constant `REPORT_CRON_UTC` in [`bot/lib/config.ts`](bot/lib/config.ts), set to `0 20 * * *`. No environment variable overrides it. Cursor hosting registers schedules at deploy, before any environment value reaches the agent, so change the constant and deploy again.
- Changing the cron changes when the report is posted. It does not change which day is reported: that is always the UTC day before the fire.
- The schedule module reads no environment value when it loads. The tools read their config when they are called.
- The handler uses `callTool`, so no model turn starts and no session is created.
- It stops at the first tool error and throws `<tool> failed: <result>`.
- `agent-sdk dev` does not fire schedules. Dispatch by hand as shown in [Run it locally](#run-it-locally).
- Run schedules in one `serve` process per project. Two processes would both fire.

To report an earlier day, call `post_daily_report` with that `reportDate`.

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
| `test/report.test.ts` | Rounding, the previous-day rule, the trend days, every sample figure, the parent message, two renders matching, the business name, Slack escaping, and the three committed examples against a fresh run |
| `test/delivery.test.ts` | The parent message and one threaded PNG per section, in order and with the parent's `ts`, a second run that is `deduped` with no Slack call, a run that failed midway and continues its thread, and file delivery |
| `test/feedback.test.ts` | Who is asked for feedback and how often, the ask message, scores, replies, reactions, the export, and no ask after a failed or partial report |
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

[`evals/report-design/`](evals/report-design/index.eval.ts) checks that the parent message, every reply, and every chart are right, across days of good, missing, distorted, and invalid data. The charts are drawn in code, so these cases send no model turn and need no Cursor credential.

```bash
pnpm eval:design                                 # every case
npx agent-sdk eval --dir . --tag missing         # one group
npx agent-sdk eval --dir . report-design/distorted-outlier
```

| Group | What must hold |
| --- | --- |
| `correct` | Ordinary days, including the two committed sample days. Every figure, row, total, bar, and column matches the raw rows |
| `missing` | No turns, no sessions, no failures, or no optional fields. An empty panel says so and draws no bar, and no average divides by zero |
| `distorted` | Valid but extreme rows: one huge outlier, all-zero costs, ties, 90-character names, names Inter cannot draw, names with Slack or XML markup, lists of 90 rows, sub-cent costs, nine-figure costs. The layout holds and the figures stay right |
| `malformed` | Invalid rows: a feature with no key, an unknown outcome, a cost of `12,50`, a negative cost, a duplicate turn. The report refuses to render. The error names the rule and, when the row has an id, the row |

Each case that renders is graded in parts, so a failure names the metric it belongs to:

- **One part per section.** The chart has its title, subtitle, total, and panels. The rows, order, amounts, shares, reply text, and alt text match figures worked out from the raw rows by [`oracle.ts`](evals/report-design/oracle.ts), which shares no code with `bot/lib`. Each bar and column is in proportion to its amount and in the right colour.
- `parent_message`: the whole message matches the raw rows.
- `structure`: the six charts are there once each, in order.
- `geometry`: nothing sits outside the margins, and no text touches other text or a bar.
- `images`: two renders give the same hash and the same bytes. Each PNG has the right size, and its pixels show the bars in their colours and the text with enough contrast.
- `scenario`: the case's own proof, such as which panels are empty or that a one-cent row kept a visible bar.

The checks read each chart back from its SVG with [`chart-reader.ts`](evals/report-design/chart-reader.ts). The titles, panels, row limits, colours, and reply text they expect are written out in [`expected-charts.ts`](evals/report-design/expected-charts.ts), not read from `bot/lib`. A deliberate design change therefore fails these evals until that file is updated in the same change.

To add a case, append to [`ordinary-cases.ts`](evals/report-design/ordinary-cases.ts), [`distorted-cases.ts`](evals/report-design/distorted-cases.ts), or [`reject-cases.ts`](evals/report-design/reject-cases.ts). A render case lists its raw rows and the panels that must be empty. The expected figures are computed from the rows, so there is nothing else to fill in.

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
| Colours or image size | `THEME` in `bot/lib/theme.ts` | Rebuild the samples |
| How a bar or column is drawn | `bot/lib/chart-svg.ts` | Rebuild the samples and update [Report format](#report-format) |
| The file and title prefix, or the name printed for a business id | `title`, `fileStem`, and `BUSINESS_LABELS` in `bot/lib/theme.ts` | Rebuild the samples, update the expected text in `test/` and `evals/report-design/expected-charts.ts` |
| A section's title, panels, or reply text | `SECTIONS` in `bot/lib/theme.ts`, `bot/lib/sections.ts` | Rebuild the samples, update `evals/report-design/expected-charts.ts` and [Report sections](#report-sections) |
| Add or reorder a section | The same two files, and `IDailyReport` in `bot/lib/metrics.ts` if it needs a new figure | Same as above |
| Slack wording | `templates/slack-highlights.txt` | Rebuild the samples, update the expected text in `test/report.test.ts` and [Slack message](#slack-message) |
| A new Slack value | `HIGHLIGHT_KEYS` and `highlightValues` in `bot/lib/highlights.ts` | Same as above |
| What counts as a failure or a ticket failure | `bot/lib/metrics.ts` | Update [Spend rules](#spend-rules), the oracle in `evals/report-design/oracle.ts`, and `bot/instructions.md` |
| Table or column names | `schema/assumed-schema.ts` | See [Remap the schema](#remap-the-schema) |
| Posting time | `REPORT_CRON_UTC` in `bot/lib/config.ts` | Update [Schedule](#schedule) and the at-a-glance table, then deploy again |
| Hosted database host | `SUPABASE_POSTGRES_EGRESS` in `bot/agent.ts` | Deploy again |

Rebuild the samples with `pnpm report:examples` and commit the files in `examples/`. `pnpm test` compares a fresh run with the committed `highlights.txt` and `thread.json`, which holds a hash of each chart, so a chart change fails until the samples are rebuilt. Then run `pnpm eval:design`.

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
| `Slack chat.postMessage did not return a message ts.` | Slack accepted the parent message but sent no `ts`, so there is no thread to reply to. Check that nothing between the agent and Slack rewrites responses |
| `Slack file upload failed with HTTP` | The upload POST was refused. Check egress to `files.slack.com` |

Other things you may see:

- **`validate` passes but a tool fails on config.** Config is read when a tool runs, not when the project loads. A bad value shows up as `Tool "<name>" failed:` followed by one of the messages above. Fix the variable named in the message.
- **A hosted run cannot connect to the database.** The host and port from your database URL are not in `SUPABASE_POSTGRES_EGRESS`, or the agent was not deployed again after the change. See [Deploy](#deploy).
- **`Slack chat.postMessage failed: not_in_channel.`** Invite the bot to the channel. `missing_scope` means the token lacks `chat:write`, or `files:write` when the message names a `files.` method.
- **A thread with fewer than six replies.** Slack failed partway. Call `post_daily_report` for that date again. It continues the same thread.
- **A report with zero turns.** No rows matched the business id and the UTC day. Check `FINOPS_ANALYSIS_BOT_BUSINESS_ID`, and that the `source` in the tool result is the one you expect.
- **`delivered` is `file` when you expected Slack.** The token or channel is unset, or `FINOPS_ANALYSIS_BOT_DELIVERY=file` is set.
- **The committed examples test fails after an edit.** A chart or a message changed. Rebuild the samples and commit them.

## Layout

```text
agent-sdk/finops-analysis-bot/
├── .env.example                      every variable, with placeholders
├── .gitignore                        local state and env files
├── AGENTS.md                         notes for coding agents editing this project
├── README.md                         this file
├── package.json                      scripts and dependencies
├── pnpm-lock.yaml                    locked versions
├── slack-manifest.json               the Slack permissions the app asks for
├── tsconfig.json                     typecheck settings
├── bot/                              the agent: prompt, schedule, tools, and shared code
│   ├── artifacts.ts                  the feedback record store
│   ├── agent.ts                      model, egress hosts, secret names, the hosted database host
│   ├── instructions.md               served prompt: what the model may and may not do
│   ├── channels/                     what the agent receives from Slack
│   │   └── slack.ts                  score clicks, replies, and reactions; never starts the model
│   ├── schedules/                    the one cron trigger
│   │   └── daily-finops.ts           the cron trigger; calls the four tools, no model turn
│   ├── tools/                        the four tools, one file each; the filename is the tool name
│   │   ├── load_turn_runs.ts         summary of the day's turn rows
│   │   ├── load_session_runs.ts      summary of the day's session rows
│   │   ├── build_daily_report.ts     render and store the message and charts
│   │   └── post_daily_report.ts      render, store, post the thread, skip a repeat
│   └── lib/                          shared code, never discovered as tools
│       ├── chart-png.ts              turns a chart SVG into a PNG
│       ├── chart-svg.ts              draws bars and columns as SVG
│       ├── chart-text.ts             the bundled font, text measuring, and label cutting
│       ├── config.ts                 reads and validates the environment; holds the cron constant
│       ├── dates.ts                  UTC day window, the previous-day rule, the trend days
│       ├── db.ts                     read-only Postgres client and SQL guard
│       ├── delivery.ts               stores the report, posts the thread, dedupes, resumes
│       ├── feedback-setup.ts         connects feedback to this agent's settings and storage
│       ├── feedback/                 the feedback feature
│       │   ├── ask-policy.ts         decides whether to ask
│       │   ├── clean-comment.ts      removes secrets and emails from comments
│       │   ├── collect.ts            asks for a score and stores the answers
│       │   ├── export.ts             reads every stored record
│       │   ├── inbound.ts            sorts Slack messages into replies and export requests
│       │   ├── record.ts             the fields of one record
│       │   ├── slack.ts              the text and buttons of the ask
│       │   └── version.ts            the agent version saved with each record
│       ├── hash.ts                   key-sorted JSON and SHA-256
│       ├── highlights.ts             fills the Slack template from the report
│       ├── lock.ts                   runs updates to the same key one at a time
│       ├── metrics.ts                computes the IDailyReport object
│       ├── money.ts                  integer-cent parsing and formatting
│       ├── paths.ts                  project root and direct-run check
│       ├── pipeline.ts               query, compute, render: used by tools and scripts
│       ├── rows.ts                   strict parsing of turn, session, and trend rows
│       ├── run-script.ts             runs a query script as a child process
│       ├── sample.ts                 reads and filters the sample files
│       ├── sections.ts               the reply text and chart data of each section
│       ├── slack-text.ts             escapes row values for Slack
│       ├── slack.ts                  parent message and threaded image upload
│       ├── theme.ts                  colours, image size, and the section list
│       └── tool-env.ts               forces sample data and file delivery in evals
├── schema/                           the physical table and column names
│   └── assumed-schema.ts             the only physical table and column names
├── scripts/                          query scripts run as child processes, and local build scripts
│   ├── query-turns.ts                read-only turn SQL
│   ├── query-sessions.ts             read-only session SQL
│   ├── query-daily-spend.ts          read-only spend per day for the trend
│   ├── export-feedback.ts            writes stored feedback to a file
│   ├── run-report.ts                 builds the report locally, twice, and compares
│   ├── render-examples.ts            rebuilds the three reports in examples/
│   └── render-seed.ts                writes sample-data/seed.sql
├── templates/                        the Slack message template
│   └── slack-highlights.txt          the Slack template
├── sample-data/                      sample rows and the scratch seed
│   ├── day.json                      sample rows for 2026-11-29
│   ├── high-volume-day.json          sample rows for 2026-11-27
│   ├── history.json                  invented spend for the trend days before them
│   └── seed.sql                      generated scratch-database seed
├── examples/                         committed reference reports
│   ├── standard-day/                 parent message, replies, and charts: a typical day
│   ├── high-volume-day/              parent message, replies, and charts: a busy day
│   └── no-activity-day/              parent message, replies, and charts: a day with no runs
├── test/                             offline tests, including this README's
│   ├── agent.test.ts                 egress entries and the schedule cron
│   ├── delivery.test.ts              the Slack thread, dedupe, and resume
│   ├── feedback.test.ts              asks, answers, reactions, and the export
│   ├── readme.test.ts                this README against the code
│   ├── report-design.test.ts         design cases, and that each check catches its fault
│   ├── report.test.ts                figures, rendering, and the committed examples
│   └── sql.test.ts                   SQL, seed, and config guards
└── evals/                            eval settings, the smoke eval, and the report design evals
    ├── evals.config.ts               eval settings
    ├── smoke.eval.ts                 the tools run in order
    └── report-design/                design cases, checks, and the chart reader
        ├── case-rows.ts              case types and row builders
        ├── cases.ts                  every case, in one list
        ├── chart-reader.ts           reads a chart back from its SVG
        ├── checks.ts                 runs a case and grades each part
        ├── distorted-cases.ts        valid but extreme rows
        ├── drawing-checks.ts         overlap, margins, and PNG pixels
        ├── expected-charts.ts        the design contract: titles, panels, colours, and text
        ├── index.eval.ts             one eval case per design case
        ├── mixed-day.ts              a day that covers each branch of the ticket rule
        ├── oracle.ts                 expected figures from raw rows, sharing no code with bot/lib
        ├── ordinary-cases.ts         ordinary days and days with data missing
        └── reject-cases.ts           invalid rows the report must refuse
```

The three folders under `examples/` are listed as one line each. Each holds `highlights.txt`, `thread.json`, and one PNG per section.

## Dependencies

The scaffold ships with `@grok/agent-sdk` and `zod`. This template adds four packages it cannot work without.

| Package | Version | Why |
| --- | --- | --- |
| `@grok/agent-sdk` | `^0.7.4` | Runtime and CLI |
| `zod` | `^4.6.5` | Tool input schemas |
| `@resvg/resvg-js` | `^2.6.2` | Turns each chart SVG into a PNG in process, so no model or browser is in the render path |
| `@expo-google-fonts/inter` | `^0.4.3` | The Inter font files. A hosted machine may have no fonts, and the charts would then have no text |
| `pg` | `^8.16.3` | Postgres client for the read-only Supabase queries |
| `tsx` | `^4.21.0` | Runs the TypeScript query scripts as child processes, and the tests |

`typescript` and the `@types` packages are development only.

## Keeping this README current

This README is part of the template. A change to the agent updates it in the same pull request.

`pnpm test` runs [`test/readme.test.ts`](test/readme.test.ts), which reads this file and fails when it disagrees with the code:

- the [Configure the agent](#configure-the-agent) table against the variables `bot/lib/config.ts` reads, their defaults, and `.env.example`
- the [Tools](#tools) table against the files in `bot/tools/` and each tool's `effect`
- the [Report sections](#report-sections) table against `SECTIONS` in `bot/lib/theme.ts`
- the [Assumed schema](#assumed-schema) tables and allowed values against `schema/assumed-schema.ts`
- the [Slack message](#slack-message) template, sample, and placeholder list against the files and `HIGHLIGHT_KEYS`
- the [Layout](#layout) tree against the files on disk, in both directions, with one line per file and `examples/` folders as one line each
- the [How it works](#how-it-works) diagram against the code: the schedule file and cron, the four tools in the order the schedule calls them, every file path it names, and the model-free legend
- the order of the main sections, which follows the README of the CI remediation agent: how it works, run the checks, configure, the domain sections, tools, safety, evals, deploy, then the layout
- the [Dependencies](#dependencies) table against `package.json`, plus every `pnpm` script named here
- the model, the HTTPS egress hosts, and the secret names against `bot/agent.ts`
- the cron in [At a glance](#at-a-glance) and [Schedule](#schedule) against `REPORT_CRON_UTC`
- each message in the [Troubleshooting](#troubleshooting) table against the source
- every relative link and image

The test cannot check prose. When behaviour changes, also read [How it works](#how-it-works), [Spend rules](#spend-rules), and [Change the report](#change-the-report), and rerun any command whose output is quoted here.
