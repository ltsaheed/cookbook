import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import * as pg from "pg";

import { ident } from "../schema/assumed-schema.js";
import { assertSelectOnly, rowTypes } from "../bot/lib/db.js";
import { loadConfig, REPORT_CRON_UTC } from "../bot/lib/config.js";
import { projectRoot } from "../bot/lib/paths.js";
import { parseSession, parseTurn } from "../bot/lib/rows.js";
import { readSampleFile } from "../bot/lib/sample.js";
import { renderSeed } from "../scripts/render-seed.js";
import { dailySpendSelectSql } from "../scripts/query-daily-spend.js";
import { sessionsSelectSql } from "../scripts/query-sessions.js";
import { turnsSelectSql } from "../scripts/query-turns.js";

test("report SQL is parameterized and read-only", () => {
  for (const sql of [turnsSelectSql(), sessionsSelectSql(), dailySpendSelectSql()]) {
    assertSelectOnly(sql);
    assert.match(sql, /\$1/);
    assert.match(sql, /\$2::timestamptz/);
    assert.match(sql, /\$3::timestamptz/);
  }
  assert.match(turnsSelectSql(), /from otel_turn_run/);
  assert.match(sessionsSelectSql(), /from otel_session_run/);
  assert.match(dailySpendSelectSql(), /from otel_turn_run/);
  assert.match(dailySpendSelectSql(), /at time zone 'UTC'/);
  assert.throws(() => assertSelectOnly("delete from otel_turn_run"));
  assert.throws(() => ident("turn;drop"));
});

test("renaming a column changes only the schema interpolation", () => {
  const sql = turnsSelectSql();
  const remapped = turnsSelectSql({
    turns: {
      table: "agent_turns",
      columns: {
        ...sqlColumns(),
        costUsd: { name: "spend_usd", ddl: "numeric(14, 6) not null" },
      },
    },
  });
  assert.match(remapped, /agent_turns/);
  assert.match(remapped, /spend_usd::text as cost_usd/);
  assert.doesNotMatch(remapped, /cost_usd::text/);
  assert.notEqual(sql, remapped);
});

test("rows parse with started_at and cost_usd as Postgres sends them", () => {
  const { TIMESTAMPTZ, NUMERIC } = pg.types.builtins;
  const fromPostgres = {
    started_at: rowTypes.getTypeParser(TIMESTAMPTZ, "text")("2026-12-21 17:15:00.25+02"),
    cost_usd: rowTypes.getTypeParser(NUMERIC, "text")("1.005000"),
  };
  const sample = readSampleFile();
  for (const row of [
    parseTurn({ ...asObject(sample.turns[0]), ...fromPostgres }),
    parseSession({ ...asObject(sample.sessions[0]), ...fromPostgres }),
  ]) {
    assert.equal(row.started_at, "2026-12-21T15:15:00.250Z");
    assert.equal(row.cents, 101);
  }
});

test("seed.sql matches the generator", () => {
  const committed = fs.readFileSync(path.join(projectRoot(), "sample-data", "seed.sql"), "utf8");
  assert.equal(renderSeed(), committed);
  assert.match(committed, /insert into otel_turn_run/);
  assert.doesNotMatch(committed, /xoxb-|postgres:\/\//);
});

test("timezone and Slack config fail closed, and the cron is set only in code", () => {
  assert.equal(loadConfig({ FINOPS_ANALYSIS_BOT_TIMEZONE: "GMT" }).timezone, "UTC");
  assert.throws(() => loadConfig({ FINOPS_ANALYSIS_BOT_TIMEZONE: "America/New_York" }));
  assert.equal(REPORT_CRON_UTC, "0 20 * * *");
  assert.equal("cron" in loadConfig({ FINOPS_ANALYSIS_BOT_CRON: "0 6 * * *" }), false);
  assert.throws(() =>
    loadConfig({
      FINOPS_ANALYSIS_BOT_DELIVERY: "slack",
      FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN: "xoxb-test",
      FINOPS_ANALYSIS_BOT_SLACK_CHANNEL: "#finops",
    }),
  );
});

function asObject(value: unknown): object {
  assert.ok(value !== null && typeof value === "object");
  return value;
}

function sqlColumns() {
  return {
    turnId: { name: "turn_id", ddl: "text primary key" },
    sessionId: { name: "session_id", ddl: "text not null" },
    businessId: { name: "business_id", ddl: "text not null" },
    startedAt: { name: "started_at", ddl: "timestamptz not null" },
    model: { name: "model", ddl: "text not null" },
    inputTokens: { name: "input_tokens", ddl: "integer not null" },
    outputTokens: { name: "output_tokens", ddl: "integer not null" },
    costUsd: { name: "cost_usd", ddl: "numeric(14, 6) not null" },
    team: { name: "team", ddl: "text not null" },
    category: { name: "category", ddl: "text not null" },
    featureKey: { name: "feature_key", ddl: "text" },
    bugfixKey: { name: "bugfix_key", ddl: "text" },
    ticketId: { name: "ticket_id", ddl: "text" },
    ticketStatus: { name: "ticket_status", ddl: "text" },
    outcome: { name: "outcome", ddl: "text not null" },
    toolCalls: { name: "tool_calls", ddl: "jsonb not null" },
  } as const;
}
