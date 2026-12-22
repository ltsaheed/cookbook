import { loadConfig, type FinopsConfig } from "../bot/lib/config.js";
import { priorTrendWindow, readDateArg, type UtcWindow } from "../bot/lib/dates.js";
import { queryReadOnly } from "../bot/lib/db.js";
import { centsToDecimal } from "../bot/lib/money.js";
import { isDirectRun } from "../bot/lib/paths.js";
import { parseTurn } from "../bot/lib/rows.js";
import { filterSampleTurns } from "../bot/lib/sample.js";
import { assumedSchema, ident } from "../schema/assumed-schema.js";

/**
 * Read-only turn spend per UTC day. Each cost is rounded to cents before the
 * sum, as `decimalToCents` does, so a day has the same total here as in its
 * own report.
 */
export function dailySpendSelectSql(): string {
  const { table, columns: c } = assumedSchema.turns;
  const day = `to_char(${ident(c.startedAt.name)}::timestamptz at time zone 'UTC', 'YYYY-MM-DD')`;
  const cost = `round(${ident(c.costUsd.name)}::numeric, 2)`;
  return `
select
  ${day} as day,
  sum(${cost})::text as cost_usd,
  coalesce(sum(${cost}) filter (where ${ident(c.outcome.name)}::text = 'failure'), 0)::text as failure_cost_usd
from ${ident(table)}
where ${ident(c.businessId.name)} = $1
  and ${ident(c.startedAt.name)} >= $2::timestamptz
  and ${ident(c.startedAt.name)} < $3::timestamptz
group by 1
order by 1 asc
`.trim();
}

async function readRows(config: FinopsConfig, window: UtcWindow): Promise<unknown[]> {
  switch (config.source) {
    case "sample":
      return sampleRows(config.businessId, window);
    case "supabase":
      if (!config.databaseUrl) {
        throw new Error("FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL is required when DATA_SOURCE is supabase.");
      }
      return queryReadOnly(config.databaseUrl, dailySpendSelectSql(), [
        config.businessId,
        window.start,
        window.end,
      ]);
    default: {
      const unhandled: never = config.source;
      throw new Error(`Unknown data source ${String(unhandled)}`);
    }
  }
}

function sampleRows(businessId: string, window: UtcWindow): unknown[] {
  const days = new Map<string, { cents: number; failureCents: number }>();
  for (const turn of filterSampleTurns(businessId, window).map(parseTurn)) {
    const day = new Date(turn.started_at).toISOString().slice(0, 10);
    const total = days.get(day) ?? { cents: 0, failureCents: 0 };
    total.cents += turn.cents;
    total.failureCents += turn.outcome === "failure" ? turn.cents : 0;
    days.set(day, total);
  }
  return [...days].sort().map(([day, total]) => ({
    day,
    cost_usd: centsToDecimal(total.cents),
    failure_cost_usd: centsToDecimal(total.failureCents),
  }));
}

async function main(): Promise<void> {
  const reportDate = readDateArg(process.argv);
  const config = loadConfig();
  const rows = await readRows(config, priorTrendWindow(reportDate));
  process.stdout.write(
    `${JSON.stringify({ reportDate, businessId: config.businessId, source: config.source, rows })}\n`,
  );
}

if (isDirectRun(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "query-daily-spend failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
