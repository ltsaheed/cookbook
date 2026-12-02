import { assumedSchema, ident, type AssumedSchema } from "../schema/assumed-schema.js";
import { loadConfig, type FinopsConfig } from "../bot/lib/config.js";
import { readDateArg, utcDayWindow, type UtcWindow } from "../bot/lib/dates.js";
import { queryReadOnly } from "../bot/lib/db.js";
import { isDirectRun } from "../bot/lib/paths.js";
import { byTurnId, parseTurn, type TurnRow } from "../bot/lib/rows.js";
import { filterSampleTurns } from "../bot/lib/sample.js";

type NamedColumn = { readonly name: string; readonly ddl: string };

/** Read-only turn query. Physical names come only from schema/assumed-schema.ts. */
export function turnsSelectSql(
  schema: {
    turns: {
      table: string;
      columns: { [K in keyof AssumedSchema["turns"]["columns"]]: NamedColumn };
    };
  } = assumedSchema,
): string {
  const table = schema.turns;
  const c = table.columns;
  return `
select
  ${ident(c.turnId.name)}::text as turn_id,
  ${ident(c.sessionId.name)}::text as session_id,
  ${ident(c.businessId.name)}::text as business_id,
  ${ident(c.startedAt.name)}::timestamptz as started_at,
  ${ident(c.model.name)}::text as model,
  ${ident(c.inputTokens.name)}::int as input_tokens,
  ${ident(c.outputTokens.name)}::int as output_tokens,
  ${ident(c.costUsd.name)}::text as cost_usd,
  ${ident(c.team.name)}::text as team,
  ${ident(c.category.name)}::text as category,
  ${ident(c.featureKey.name)}::text as feature_key,
  ${ident(c.bugfixKey.name)}::text as bugfix_key,
  ${ident(c.ticketId.name)}::text as ticket_id,
  ${ident(c.ticketStatus.name)}::text as ticket_status,
  ${ident(c.outcome.name)}::text as outcome,
  ${ident(c.toolCalls.name)}::jsonb as tool_calls
from ${ident(table.table)}
where ${ident(c.businessId.name)} = $1
  and ${ident(c.startedAt.name)} >= $2::timestamptz
  and ${ident(c.startedAt.name)} < $3::timestamptz
order by ${ident(c.turnId.name)} asc
`.trim();
}

export async function queryTurns(config: FinopsConfig, reportDate: string): Promise<TurnRow[]> {
  const window = utcDayWindow(reportDate);
  const raw = await readRows(config, window, turnsSelectSql());
  return raw.map(parseTurn).sort(byTurnId);
}

async function readRows(config: FinopsConfig, window: UtcWindow, sql: string): Promise<unknown[]> {
  switch (config.source) {
    case "sample":
      return filterSampleTurns(config.businessId, window);
    case "supabase":
      if (!config.databaseUrl) {
        throw new Error("FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL is required when DATA_SOURCE is supabase.");
      }
      return queryReadOnly(config.databaseUrl, sql, [config.businessId, window.start, window.end]);
    default: {
      const neverSource: never = config.source;
      throw new Error(`Unknown data source ${String(neverSource)}`);
    }
  }
}

async function main(): Promise<void> {
  const reportDate = readDateArg(process.argv);
  const config = loadConfig();
  const rows = await queryTurns(config, reportDate);
  process.stdout.write(
    `${JSON.stringify({ reportDate, businessId: config.businessId, source: config.source, rows })}\n`,
  );
}

if (isDirectRun(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "query-turns failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
