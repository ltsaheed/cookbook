import { assumedSchema, ident, type AssumedSchema } from "../schema/assumed-schema.js";
import { loadConfig, type FinopsConfig } from "../bot/lib/config.js";
import { readDateArg, utcDayWindow, type UtcWindow } from "../bot/lib/dates.js";
import { queryReadOnly } from "../bot/lib/db.js";
import { isDirectRun } from "../bot/lib/paths.js";
import { bySessionId, parseSession, type SessionRow } from "../bot/lib/rows.js";
import { filterSampleSessions } from "../bot/lib/sample.js";

type NamedColumn = { readonly name: string; readonly ddl: string };

/** Read-only session query. Physical names come only from schema/assumed-schema.ts. */
export function sessionsSelectSql(
  schema: {
    sessions: {
      table: string;
      columns: { [K in keyof AssumedSchema["sessions"]["columns"]]: NamedColumn };
    };
  } = assumedSchema,
): string {
  const table = schema.sessions;
  const c = table.columns;
  return `
select
  ${ident(c.sessionId.name)}::text as session_id,
  ${ident(c.businessId.name)}::text as business_id,
  ${ident(c.startedAt.name)}::timestamptz as started_at,
  ${ident(c.model.name)}::text as model,
  ${ident(c.costUsd.name)}::text as cost_usd,
  ${ident(c.team.name)}::text as team,
  ${ident(c.outcome.name)}::text as outcome,
  ${ident(c.turnCount.name)}::int as turn_count,
  ${ident(c.ticketId.name)}::text as ticket_id,
  ${ident(c.ticketStatus.name)}::text as ticket_status
from ${ident(table.table)}
where ${ident(c.businessId.name)} = $1
  and ${ident(c.startedAt.name)} >= $2::timestamptz
  and ${ident(c.startedAt.name)} < $3::timestamptz
order by ${ident(c.sessionId.name)} asc
`.trim();
}

export async function querySessions(config: FinopsConfig, reportDate: string): Promise<SessionRow[]> {
  const window = utcDayWindow(reportDate);
  const raw = await readRows(config, window, sessionsSelectSql());
  return raw.map(parseSession).sort(bySessionId);
}

async function readRows(config: FinopsConfig, window: UtcWindow, sql: string): Promise<unknown[]> {
  switch (config.source) {
    case "sample":
      return filterSampleSessions(config.businessId, window);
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
  const rows = await querySessions(config, reportDate);
  process.stdout.write(
    `${JSON.stringify({ reportDate, businessId: config.businessId, source: config.source, rows })}\n`,
  );
}

if (isDirectRun(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "query-sessions failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
