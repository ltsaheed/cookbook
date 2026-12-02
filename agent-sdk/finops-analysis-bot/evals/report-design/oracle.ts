/**
 * The expected figures for one day, worked out from the raw rows.
 *
 * This file imports nothing from bot/lib on purpose. If it shared the
 * report's own sums and formatters, an eval could not catch a bug in them.
 */

export type RawToolCall = {
  name: string;
  cost_usd: string;
  outcome: "success" | "failure";
};

export type RawTurn = {
  turn_id: string;
  session_id: string;
  business_id: string;
  started_at: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: string;
  team: string;
  category: "feature" | "bugfix" | "investigation" | "other";
  feature_key: string | null;
  bugfix_key: string | null;
  ticket_id: string | null;
  ticket_status: "in_progress" | "failed" | "done" | "cancelled" | null;
  outcome: "success" | "failure";
  tool_calls: RawToolCall[];
};

export type RawSession = {
  session_id: string;
  business_id: string;
  started_at: string;
  model: string;
  cost_usd: string;
  team: string;
  outcome: "success" | "failure";
  turn_count: number;
  ticket_id: string | null;
  ticket_status: "in_progress" | "failed" | "done" | "cancelled" | null;
};

export type Line = { key: string; cents: number; count: number };
export type ModelLine = Line & { input: number; output: number };
export type Ranked = { id: string; cents: number; model: string };
export type FailureLine = { id: string; model: string; team: string; ticket: string; cents: number };

export type Expected = {
  turnCount: number;
  sessionCount: number;
  turnSpend: number;
  sessionSpend: number;
  highestTurn: Ranked | null;
  highestSession: Ranked | null;
  models: ModelLine[];
  categories: Line[];
  features: Line[];
  bugfixes: Line[];
  teams: Line[];
  tools: Line[];
  failures: FailureLine[];
  failureSpend: number;
  failureSessionCount: number;
  failureSessionSpend: number;
  tickets: Line[];
  ticketSpend: number;
};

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
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

function group(entries: readonly { key: string; cents: number }[]): Line[] {
  const lines: Line[] = [];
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

function top(rows: readonly Ranked[]): Ranked | null {
  const sorted = [...rows].sort((left, right) =>
    order({ key: left.id, cents: left.cents }, { key: right.id, cents: right.cents }),
  );
  return sorted[0] ?? null;
}

function total(rows: readonly { cents: number }[]): number {
  return rows.reduce((sum, row) => sum + row.cents, 0);
}

export function expectedFor(rawTurns: readonly RawTurn[], rawSessions: readonly RawSession[]): Expected {
  const turns = rawTurns.map((row) => ({ ...row, cents: cents(row.cost_usd) }));
  const sessions = rawSessions.map((row) => ({ ...row, cents: cents(row.cost_usd) }));
  const failed = turns.filter((row) => row.outcome === "failure");
  const failedSessions = sessions.filter((row) => row.outcome === "failure");

  const models = group(turns.map((row) => ({ key: row.model, cents: row.cents }))).map((line) => {
    const rows = turns.filter((row) => row.model === line.key);
    return {
      ...line,
      input: rows.reduce((sum, row) => sum + row.input_tokens, 0),
      output: rows.reduce((sum, row) => sum + row.output_tokens, 0),
    };
  });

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
    highestTurn: top(turns.map((row) => ({ id: row.turn_id, cents: row.cents, model: row.model }))),
    highestSession: top(sessions.map((row) => ({ id: row.session_id, cents: row.cents, model: row.model }))),
    models,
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
      .map((row) => ({
        id: row.turn_id,
        model: row.model,
        team: row.team,
        ticket: row.ticket_id ?? "none",
        cents: row.cents,
      }))
      .sort((left, right) => order({ key: left.id, cents: left.cents }, { key: right.id, cents: right.cents })),
    failureSpend: total(failed),
    failureSessionCount: failedSessions.length,
    failureSessionSpend: total(failedSessions),
    tickets,
    ticketSpend: total(tickets),
  };
}
