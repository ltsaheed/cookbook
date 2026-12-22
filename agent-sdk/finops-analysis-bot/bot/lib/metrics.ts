import type { DataSource } from "./config.js";
import { formatAverageUsd, formatShare } from "./money.js";
import type { SessionRow, TurnRow } from "./rows.js";

export type MoneyRow = {
  key: string;
  cents: number;
  count: number;
};

export type ModelRow = MoneyRow & {
  inputTokens: number;
  outputTokens: number;
};

export type RankedId = {
  id: string;
  cents: number;
  model: string;
};

export type FailureTurn = {
  id: string;
  model: string;
  team: string;
  cents: number;
  ticketId: string;
};

export type TicketRow = {
  id: string;
  cents: number;
  turns: number;
};

export type DailyReport = {
  reportDate: string;
  businessId: string;
  source: DataSource;
  windowStart: string;
  windowEnd: string;
  turnCount: number;
  sessionCount: number;
  turnSpendCents: number;
  sessionSpendCents: number;
  avgTurn: string;
  avgSession: string;
  highestTurn: RankedId | null;
  highestSession: RankedId | null;
  byModel: ModelRow[];
  byCategory: MoneyRow[];
  byFeature: MoneyRow[];
  byBugfix: MoneyRow[];
  byTeam: MoneyRow[];
  failureSpendCents: number;
  failureTurnCount: number;
  failureShare: string;
  successSpendCents: number;
  failureTurns: FailureTurn[];
  failureSessionCount: number;
  failureSessionSpendCents: number;
  byTool: MoneyRow[];
  ticketFailureSpendCents: number;
  ticketFailureCount: number;
  tickets: TicketRow[];
};

function compareKey(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function bySpendThenKey(left: MoneyRow, right: MoneyRow): number {
  return right.cents - left.cents || compareKey(left.key, right.key);
}

export function sumBy(rows: readonly { key: string; cents: number }[]): MoneyRow[] {
  const map = new Map<string, MoneyRow>();
  for (const row of rows) {
    const current = map.get(row.key) ?? { key: row.key, cents: 0, count: 0 };
    current.cents += row.cents;
    current.count += 1;
    map.set(row.key, current);
  }
  return [...map.values()].sort(bySpendThenKey);
}

/** A join that fans out returns a row twice. Charting it would double its cost. */
function assertUnique(ids: readonly string[], column: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new Error(`Duplicate ${column} ${id}. Each row must appear once in the report day.`);
    }
    seen.add(id);
  }
}

function highest(rows: readonly RankedId[]): RankedId | null {
  const sorted = [...rows].sort(
    (left, right) => right.cents - left.cents || compareKey(left.id, right.id),
  );
  return sorted[0] ?? null;
}

export function computeReport(input: {
  reportDate: string;
  businessId: string;
  source: DataSource;
  windowStart: string;
  windowEnd: string;
  turns: readonly TurnRow[];
  sessions: readonly SessionRow[];
}): DailyReport {
  const turns = [...input.turns];
  const sessions = [...input.sessions];
  assertUnique(
    turns.map((row) => row.turn_id),
    "turn_id",
  );
  assertUnique(
    sessions.map((row) => row.session_id),
    "session_id",
  );
  const turnSpendCents = turns.reduce((sum, row) => sum + row.cents, 0);
  const sessionSpendCents = sessions.reduce((sum, row) => sum + row.cents, 0);
  const failureTurns = turns.filter((row) => row.outcome === "failure");
  const failureSpendCents = failureTurns.reduce((sum, row) => sum + row.cents, 0);
  const failureSessions = sessions.filter((row) => row.outcome === "failure");
  const modelMap = new Map<string, ModelRow>();
  for (const turn of turns) {
    const current = modelMap.get(turn.model) ?? {
      key: turn.model,
      cents: 0,
      count: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
    current.cents += turn.cents;
    current.count += 1;
    current.inputTokens += turn.input_tokens;
    current.outputTokens += turn.output_tokens;
    modelMap.set(turn.model, current);
  }
  const tickets = ticketFailures(turns);
  return {
    reportDate: input.reportDate,
    businessId: input.businessId,
    source: input.source,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    turnCount: turns.length,
    sessionCount: sessions.length,
    turnSpendCents,
    sessionSpendCents,
    avgTurn: formatAverageUsd(turnSpendCents, turns.length),
    avgSession: formatAverageUsd(sessionSpendCents, sessions.length),
    highestTurn: highest(turns.map((row) => ({ id: row.turn_id, cents: row.cents, model: row.model }))),
    highestSession: highest(
      sessions.map((row) => ({ id: row.session_id, cents: row.cents, model: row.model })),
    ),
    byModel: [...modelMap.values()].sort(bySpendThenKey),
    byCategory: sumBy(turns.map((row) => ({ key: row.category, cents: row.cents }))),
    byFeature: sumBy(
      turns.filter((row) => row.category === "feature" && row.feature_key).map((row) => ({
        key: row.feature_key as string,
        cents: row.cents,
      })),
    ),
    byBugfix: sumBy(
      turns.filter((row) => row.category === "bugfix" && row.bugfix_key).map((row) => ({
        key: row.bugfix_key as string,
        cents: row.cents,
      })),
    ),
    byTeam: sumBy(turns.map((row) => ({ key: row.team, cents: row.cents }))),
    failureSpendCents,
    failureTurnCount: failureTurns.length,
    failureShare: formatShare(failureSpendCents, turnSpendCents),
    successSpendCents: turnSpendCents - failureSpendCents,
    failureTurns: failureTurns
      .map((row) => ({
        id: row.turn_id,
        model: row.model,
        team: row.team,
        cents: row.cents,
        ticketId: row.ticket_id ?? "none",
      }))
      .sort((left, right) => right.cents - left.cents || compareKey(left.id, right.id)),
    failureSessionCount: failureSessions.length,
    failureSessionSpendCents: failureSessions.reduce((sum, row) => sum + row.cents, 0),
    byTool: sumBy(
      turns.flatMap((row) => row.tool_calls.map((call) => ({ key: call.name, cents: call.cents }))),
    ),
    ticketFailureSpendCents: tickets.reduce((sum, row) => sum + row.cents, 0),
    ticketFailureCount: tickets.length,
    tickets,
  };
}

/**
 * A ticket is in-progress to failure when this day contains at least one
 * turn with ticket_status in_progress and at least one turn with outcome
 * failure or ticket_status failed. The cost is every turn on that ticket.
 */
function ticketFailures(turns: readonly TurnRow[]): TicketRow[] {
  const grouped = new Map<string, TurnRow[]>();
  for (const turn of turns) {
    if (!turn.ticket_id) continue;
    const list = grouped.get(turn.ticket_id) ?? [];
    list.push(turn);
    grouped.set(turn.ticket_id, list);
  }
  const rows: TicketRow[] = [];
  for (const [id, list] of grouped) {
    const inProgress = list.some((turn) => turn.ticket_status === "in_progress");
    const failed = list.some((turn) => turn.outcome === "failure" || turn.ticket_status === "failed");
    if (!inProgress || !failed) continue;
    rows.push({
      id,
      cents: list.reduce((sum, turn) => sum + turn.cents, 0),
      turns: list.length,
    });
  }
  return rows.sort((left, right) => right.cents - left.cents || compareKey(left.id, right.id));
}
