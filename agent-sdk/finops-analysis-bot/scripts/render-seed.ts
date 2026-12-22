import fs from "node:fs";
import path from "node:path";

import { assumedSchema, ident } from "../schema/assumed-schema.js";
import { utcDayWindow } from "../bot/lib/dates.js";
import { isDirectRun, projectRoot } from "../bot/lib/paths.js";
import { parseSession, parseTurn, type SessionRow, type TurnRow } from "../bot/lib/rows.js";
import { readSampleFile } from "../bot/lib/sample.js";

export function renderSeed(): string {
  const sample = readSampleFile();
  const window = utcDayWindow(sample.report_date);
  const turns = sample.turns.map(parseTurn).sort((left, right) => compare(left.turn_id, right.turn_id));
  const sessions = sample.sessions.map(parseSession).sort((left, right) => compare(left.session_id, right.session_id));
  const turnTable = ident(assumedSchema.turns.table);
  const sessionTable = ident(assumedSchema.sessions.table);

  const lines = [
    "-- Generated from schema/assumed-schema.ts and sample-data/day.json.",
    "-- Load this into a scratch database only. The agent never runs it.",
    "-- Report queries are separate SELECT statements and stay read-only.",
    "",
    "begin;",
    "",
    createTable(turnTable, assumedSchema.turns.columns),
    createTable(sessionTable, assumedSchema.sessions.columns),
    `create index if not exists ${turnTable}_business_started_idx on ${turnTable} (${ident(assumedSchema.turns.columns.businessId.name)}, ${ident(assumedSchema.turns.columns.startedAt.name)});`,
    `create index if not exists ${sessionTable}_business_started_idx on ${sessionTable} (${ident(assumedSchema.sessions.columns.businessId.name)}, ${ident(assumedSchema.sessions.columns.startedAt.name)});`,
    "",
    `delete from ${turnTable}`,
    `where ${ident(assumedSchema.turns.columns.businessId.name)} = ${sqlString(sample.business_id)}`,
    `  and ${ident(assumedSchema.turns.columns.startedAt.name)} >= ${sqlString(window.start)}::timestamptz`,
    `  and ${ident(assumedSchema.turns.columns.startedAt.name)} < ${sqlString(window.end)}::timestamptz;`,
    `delete from ${sessionTable}`,
    `where ${ident(assumedSchema.sessions.columns.businessId.name)} = ${sqlString(sample.business_id)}`,
    `  and ${ident(assumedSchema.sessions.columns.startedAt.name)} >= ${sqlString(window.start)}::timestamptz`,
    `  and ${ident(assumedSchema.sessions.columns.startedAt.name)} < ${sqlString(window.end)}::timestamptz;`,
    "",
    insertTurns(turns),
    "",
    insertSessions(sessions),
    "",
    "commit;",
    "",
  ];

  return lines.join("\n");
}

function createTable(table: string, columns: Record<string, { name: string; ddl: string }>): string {
  const body = Object.values(columns)
    .map((column) => `  ${ident(column.name)} ${column.ddl}`)
    .join(",\n");
  return `create table if not exists ${table} (\n${body}\n);`;
}

function insertTurns(rows: readonly TurnRow[]): string {
  const columns = assumedSchema.turns.columns;
  const names = Object.values(columns).map((column) => ident(column.name));

  const values = rows.map((row) => {
    const cells: Record<keyof typeof columns, string> = {
      turnId: sqlString(row.turn_id),
      sessionId: sqlString(row.session_id),
      businessId: sqlString(row.business_id),
      startedAt: `${sqlString(row.started_at)}::timestamptz`,
      model: sqlString(row.model),
      inputTokens: String(row.input_tokens),
      outputTokens: String(row.output_tokens),
      costUsd: sqlString(row.cost_usd),
      team: sqlString(row.team),
      category: sqlString(row.category),
      featureKey: sqlNullable(row.feature_key),
      bugfixKey: sqlNullable(row.bugfix_key),
      ticketId: sqlNullable(row.ticket_id),
      ticketStatus: sqlNullable(row.ticket_status),
      outcome: sqlString(row.outcome),
      toolCalls: `${sqlString(JSON.stringify(row.tool_calls.map((call) => ({ name: call.name, cost_usd: call.cost_usd, outcome: call.outcome }))))}::jsonb`,
    };
    return `  (${Object.values(cells).join(", ")})`;
  });

  return `insert into ${ident(assumedSchema.turns.table)} (${names.join(", ")})\nvalues\n${values.join(",\n")};`;
}

function insertSessions(rows: readonly SessionRow[]): string {
  const columns = assumedSchema.sessions.columns;
  const names = Object.values(columns).map((column) => ident(column.name));

  const values = rows.map((row) => {
    const cells: Record<keyof typeof columns, string> = {
      sessionId: sqlString(row.session_id),
      businessId: sqlString(row.business_id),
      startedAt: `${sqlString(row.started_at)}::timestamptz`,
      model: sqlString(row.model),
      costUsd: sqlString(row.cost_usd),
      team: sqlString(row.team),
      outcome: sqlString(row.outcome),
      turnCount: String(row.turn_count),
      ticketId: sqlNullable(row.ticket_id),
      ticketStatus: sqlNullable(row.ticket_status),
    };
    return `  (${Object.values(cells).join(", ")})`;
  });

  return `insert into ${ident(assumedSchema.sessions.table)} (${names.join(", ")})\nvalues\n${values.join(",\n")};`;
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlNullable(value: string | null): string {
  return value === null ? "null" : sqlString(value);
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function main(): void {
  const target = path.join(projectRoot(), "sample-data", "seed.sql");
  fs.writeFileSync(target, renderSeed());
  process.stdout.write(`${target}\n`);
}

if (isDirectRun(import.meta.url)) {
  main();
}
