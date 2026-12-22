/**
 * The expected figures for one day, worked out from the raw rows.
 *
 * This file imports nothing from bot/lib on purpose. If it shared the
 * report's own sums and formatters, an eval could not catch a bug in them.
 */

import { z } from "zod";

const ticketFields = {
  ticket_id: z.string().nullable(),
  ticket_status: z.enum(["in_progress", "failed", "done", "cancelled"]).nullable(),
};
const outcomeSchema = z.enum(["success", "failure"]);
const rawToolCallSchema = z.object({
  name: z.string(),
  cost_usd: z.string(),
  outcome: outcomeSchema,
});
export type RawToolCall = z.infer<typeof rawToolCallSchema>;

export const rawTurnSchema = z.object({
  turn_id: z.string(),
  session_id: z.string(),
  business_id: z.string(),
  started_at: z.string(),
  model: z.string(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  cost_usd: z.string(),
  team: z.string(),
  category: z.enum(["feature", "bugfix", "investigation", "other"]),
  feature_key: z.string().nullable(),
  bugfix_key: z.string().nullable(),
  ...ticketFields,
  outcome: outcomeSchema,
  tool_calls: rawToolCallSchema.array(),
});
export type RawTurn = z.infer<typeof rawTurnSchema>;

export const rawSessionSchema = z.object({
  session_id: z.string(),
  business_id: z.string(),
  started_at: z.string(),
  model: z.string(),
  cost_usd: z.string(),
  team: z.string(),
  outcome: outcomeSchema,
  turn_count: z.number(),
  ...ticketFields,
});
export type RawSession = z.infer<typeof rawSessionSchema>;

export interface IRawDay {
  day: string;
  cost_usd: string;
  failure_cost_usd: string;
}

export interface ILine {
  key: string;
  cents: number;
  count: number;
}

export interface IExpected {
  turnCount: number;
  sessionCount: number;
  turnSpend: number;
  sessionSpend: number;
  inputTokens: number;
  outputTokens: number;
  highestTurn: ILine | undefined;
  highestSession: ILine | undefined;
  models: ILine[];
  categories: ILine[];
  features: ILine[];
  bugfixes: ILine[];
  teams: ILine[];
  tools: ILine[];
  /** One line per failed turn, with its team. */
  failures: (ILine & { team: string })[];
  failureSpend: number;
  failureSessionCount: number;
  failureSessionSpend: number;
  tickets: ILine[];
  ticketSpend: number;
}

/** Decimal USD string to whole cents. The third decimal rounds half up. */
export function cents(usd: string): number {
  const [whole = "0", fraction = ""] = usd.split(".");
  const digits = `${fraction}000`;
  return Number(whole) * 100 + Number(digits.slice(0, 2)) + (Number(digits[2]) >= 5 ? 1 : 0);
}

/** Whole cents as dollars, with thousands separators. */
export function usd(value: number): string {
  return `$${count(Math.floor(value / 100))}.${String(value % 100).padStart(2, "0")}`;
}

/** Average in dollars to four decimals. No rows prints $0.0000. */
export function average(total: number, rows: number): string {
  if (rows === 0) {
    return "$0.0000";
  }
  const tenThousandths = Math.round((total * 100) / rows);
  return `$${count(Math.floor(tenThousandths / 10000))}.${String(tenThousandths % 10000).padStart(4, "0")}`;
}

/** Percent to one decimal. A zero whole prints 0.0%. */
export function share(part: number, whole: number): string {
  if (whole === 0) {
    return "0.0%";
  }
  return `${(Math.round((part * 1000) / whole) / 10).toFixed(1)}%`;
}

export function count(value: number): string {
  return value.toLocaleString("en-US");
}

/** "1 turn", "2 turns", "1,200 turns". */
export function countOf(value: number, noun: string): string {
  return `${count(value)} ${noun}${value === 1 ? "" : "s"}`;
}

function order(left: { key: string; cents: number }, right: { key: string; cents: number }): number {
  if (left.cents !== right.cents) {
    return right.cents - left.cents;
  }
  return left.key < right.key ? -1 : 1;
}

function group(entries: readonly { key: string; cents: number }[]): ILine[] {
  const lines: ILine[] = [];
  for (const entry of entries) {
    const line = lines.find((item) => item.key === entry.key);
    if (line) {
      line.cents += entry.cents;
      line.count += 1;
    } else {
      lines.push({ key: entry.key, cents: entry.cents, count: 1 });
    }
  }
  return lines.sort(order);
}

function total(rows: readonly { cents: number }[]): number {
  return rows.reduce((sum, row) => sum + row.cents, 0);
}

export function expectedFor(rawTurns: readonly RawTurn[], rawSessions: readonly RawSession[]): IExpected {
  const turns = rawTurns.map((row) => ({ ...row, cents: cents(row.cost_usd) }));
  const sessions = rawSessions.map((row) => ({ ...row, cents: cents(row.cost_usd) }));
  const failed = turns.filter((row) => row.outcome === "failure");
  const failedSessions = sessions.filter((row) => row.outcome === "failure");

  const ticketIds = [...new Set(turns.flatMap((row) => (row.ticket_id ? [row.ticket_id] : [])))];
  const tickets = ticketIds
    .map((id) => turns.filter((row) => row.ticket_id === id))
    .filter(
      (rows) =>
        rows.some((row) => row.ticket_status === "in_progress") &&
        rows.some((row) => row.outcome === "failure" || row.ticket_status === "failed"),
    )
    .map((rows) => ({ key: rows[0]?.ticket_id ?? "", cents: total(rows), count: rows.length }))
    .sort(order);

  return {
    turnCount: turns.length,
    sessionCount: sessions.length,
    turnSpend: total(turns),
    sessionSpend: total(sessions),
    inputTokens: turns.reduce((sum, row) => sum + row.input_tokens, 0),
    outputTokens: turns.reduce((sum, row) => sum + row.output_tokens, 0),
    highestTurn: group(turns.map((row) => ({ key: row.turn_id, cents: row.cents })))[0],
    highestSession: group(sessions.map((row) => ({ key: row.session_id, cents: row.cents })))[0],
    models: group(turns.map((row) => ({ key: row.model, cents: row.cents }))),
    categories: group(turns.map((row) => ({ key: row.category, cents: row.cents }))),
    features: group(
      turns.flatMap((row) =>
        row.category === "feature" && row.feature_key ? [{ key: row.feature_key, cents: row.cents }] : [],
      ),
    ),
    bugfixes: group(
      turns.flatMap((row) =>
        row.category === "bugfix" && row.bugfix_key ? [{ key: row.bugfix_key, cents: row.cents }] : [],
      ),
    ),
    teams: group(turns.map((row) => ({ key: row.team, cents: row.cents }))),
    tools: group(
      turns.flatMap((row) => row.tool_calls.map((call) => ({ key: call.name, cents: cents(call.cost_usd) }))),
    ),
    failures: failed
      .map((row) => ({ key: row.turn_id, cents: row.cents, count: 1, team: row.team }))
      .sort(order),
    failureSpend: total(failed),
    failureSessionCount: failedSessions.length,
    failureSessionSpend: total(failedSessions),
    tickets,
    ticketSpend: total(tickets),
  };
}
