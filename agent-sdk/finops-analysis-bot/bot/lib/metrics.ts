import type { DataSource } from "./config.js";
import { trendDays } from "./dates.js";
import { formatAverageUsd, formatShare } from "./money.js";
import type { IDailySpendRow, SessionRow, TurnRow } from "./rows.js";

export interface IMoneyRow {
  key: string;
  cents: number;
}

export interface IModelRow extends IMoneyRow {
  inputTokens: number;
  outputTokens: number;
}

export interface IRankedId {
  id: string;
  cents: number;
}

export interface IFailureTurn {
  id: string;
  team: string;
  cents: number;
}

export interface ITicketRow {
  id: string;
  cents: number;
  turns: number;
}

export interface IDailyReport {
  reportDate: string;
  businessId: string;
  source: DataSource;
  turnCount: number;
  sessionCount: number;
  turnSpendCents: number;
  sessionSpendCents: number;
  avgTurn: string;
  avgSession: string;
  highestTurn: IRankedId | null;
  highestSession: IRankedId | null;
  byModel: IModelRow[];
  byCategory: IMoneyRow[];
  byFeature: IMoneyRow[];
  byBugfix: IMoneyRow[];
  byTeam: IMoneyRow[];
  failureSpendCents: number;
  failureTurnCount: number;
  failureShare: string;
  successSpendCents: number;
  failureTurns: IFailureTurn[];
  failureSessionCount: number;
  failureSessionSpendCents: number;
  byTool: IMoneyRow[];
  ticketFailureSpendCents: number;
  ticketFailureCount: number;
  tickets: ITicketRow[];
  /** Turn spend per UTC day, oldest first. The report day is last. */
  trend: IDailySpendRow[];
}

function compareKey(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function bySpendThenKey(left: IMoneyRow, right: IMoneyRow): number {
  return right.cents - left.cents || compareKey(left.key, right.key);
}

export function sumBy(rows: readonly { key: string; cents: number }[]): IMoneyRow[] {
  const map = new Map<string, IMoneyRow>();
  for (const row of rows) {
    const current = map.get(row.key) ?? { key: row.key, cents: 0 };
    current.cents += row.cents;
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

function highest(rows: readonly IRankedId[]): IRankedId | null {
  const sorted = [...rows].sort(
    (left, right) => right.cents - left.cents || compareKey(left.id, right.id),
  );
  return sorted[0] ?? null;
}

export function computeReport(input: {
  reportDate: string;
  businessId: string;
  source: DataSource;
  turns: readonly TurnRow[];
  sessions: readonly SessionRow[];
  /** Earlier days of the trend. A day with no turns has no row. */
  history: readonly IDailySpendRow[];
}): IDailyReport {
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
  const modelMap = new Map<string, IModelRow>();
  for (const turn of turns) {
    const current = modelMap.get(turn.model) ?? {
      key: turn.model,
      cents: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
    current.cents += turn.cents;
    current.inputTokens += turn.input_tokens;
    current.outputTokens += turn.output_tokens;
    modelMap.set(turn.model, current);
  }
  const tickets = ticketFailures(turns);
  return {
    reportDate: input.reportDate,
    businessId: input.businessId,
    source: input.source,
    turnCount: turns.length,
    sessionCount: sessions.length,
    turnSpendCents,
    sessionSpendCents,
    avgTurn: formatAverageUsd(turnSpendCents, turns.length),
    avgSession: formatAverageUsd(sessionSpendCents, sessions.length),
    highestTurn: highest(turns.map((row) => ({ id: row.turn_id, cents: row.cents }))),
    highestSession: highest(
      sessions.map((row) => ({ id: row.session_id, cents: row.cents })),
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
        team: row.team,
        cents: row.cents,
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
    trend: trendDays(input.reportDate).map((day) => {
      if (day === input.reportDate) {
        return { day, cents: turnSpendCents, failureCents: failureSpendCents };
      }
      return input.history.find((row) => row.day === day) ?? { day, cents: 0, failureCents: 0 };
    }),
  };
}

/**
 * A ticket is in-progress to failure when this day contains at least one
 * turn with ticket_status in_progress and at least one turn with outcome
 * failure or ticket_status failed. The cost is every turn on that ticket.
 */
function ticketFailures(turns: readonly TurnRow[]): ITicketRow[] {
  const grouped = new Map<string, TurnRow[]>();
  for (const turn of turns) {
    if (!turn.ticket_id) continue;
    const list = grouped.get(turn.ticket_id) ?? [];
    list.push(turn);
    grouped.set(turn.ticket_id, list);
  }
  const rows: ITicketRow[] = [];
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
