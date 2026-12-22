import {
  categoryValues,
  outcomeValues,
  ticketStatusValues,
  toolOutcomeValues,
  type Category,
  type Outcome,
  type TicketStatus,
  type ToolOutcome,
} from "../../schema/assumed-schema.js";
import { assertReportDate } from "./dates.js";
import { decimalToCents } from "./money.js";

export type ToolCall = {
  name: string;
  cost_usd: string;
  outcome: ToolOutcome;
  cents: number;
};

export type TurnRow = {
  turn_id: string;
  session_id: string;
  business_id: string;
  started_at: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: string;
  cents: number;
  team: string;
  category: Category;
  feature_key: string | null;
  bugfix_key: string | null;
  ticket_id: string | null;
  ticket_status: TicketStatus | null;
  outcome: Outcome;
  tool_calls: ToolCall[];
};

export type SessionRow = {
  session_id: string;
  business_id: string;
  started_at: string;
  model: string;
  cost_usd: string;
  cents: number;
  team: string;
  outcome: Outcome;
  turn_count: number;
  ticket_id: string | null;
  ticket_status: TicketStatus | null;
};

/** Turn spend of one UTC day, summed by the trend query. */
export interface IDailySpendRow {
  day: string;
  cents: number;
  failureCents: number;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label}.${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(record: Record<string, unknown>, key: string, label: string): string | null {
  const value = record[key];
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(`${label}.${key} must be a string or null`);
  }
  return value.trim();
}

function requiredInt(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${label}.${key} must be an integer`);
  }
  return value;
}

/** Token and turn counts. A negative count would lower a chart total. */
function requiredCount(record: Record<string, unknown>, key: string, label: string): number {
  const value = requiredInt(record, key, label);
  if (value < 0) {
    throw new Error(`${label}.${key} must not be negative. Got ${value}`);
  }
  return value;
}

/**
 * A cost as the decimal string and as integer cents. A negative cost is
 * refused: it would draw no bar and push the other shares over 100%.
 */
function requiredCost(record: Record<string, unknown>, key: string, label: string): { text: string; cents: number } {
  const text = requiredString(record, key, label);
  let cents: number;
  try {
    cents = decimalToCents(text);
  } catch (error) {
    throw new Error(`${label}.${key}: ${error instanceof Error ? error.message : "invalid USD amount"}`);
  }
  if (text.startsWith("-")) {
    throw new Error(`${label}.${key} must not be negative. Got ${text}`);
  }
  return { text, cents };
}

function oneOf<T extends string>(value: string, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`${label} must be one of ${allowed.join(", ")}. Got ${value}`);
  }
  return value as T;
}

function parseToolCall(value: unknown, label: string): ToolCall {
  const record = asRecord(value, label);
  const name = requiredString(record, "name", label);
  const cost = requiredCost(record, "cost_usd", label);
  const outcome = oneOf(requiredString(record, "outcome", label), toolOutcomeValues, `${label}.outcome`);
  return {
    name,
    cost_usd: cost.text,
    outcome,
    cents: cost.cents,
  };
}

function parseToolCalls(value: unknown, label: string): ToolCall[] {
  let raw = value;
  if (typeof raw === "string") {
    raw = JSON.parse(raw) as unknown;
  }
  if (!Array.isArray(raw)) {
    throw new Error(`${label}.tool_calls must be an array`);
  }
  return raw.map((entry, index) => parseToolCall(entry, `${label}.tool_calls[${index}]`));
}

export function parseTurn(value: unknown): TurnRow {
  const record = asRecord(value, "turn");
  const turnId = requiredString(record, "turn_id", "turn");
  const label = `turn ${turnId}`;

  const category = oneOf(requiredString(record, "category", label), categoryValues, `${label}.category`);
  const featureKey = optionalString(record, "feature_key", label);
  const bugfixKey = optionalString(record, "bugfix_key", label);
  if (category === "feature" && !featureKey) {
    throw new Error(`${label} category feature requires feature_key`);
  }
  if (category !== "feature" && featureKey) {
    throw new Error(`${label} feature_key is only valid when category is feature`);
  }
  if (category === "bugfix" && !bugfixKey) {
    throw new Error(`${label} category bugfix requires bugfix_key`);
  }
  if (category !== "bugfix" && bugfixKey) {
    throw new Error(`${label} bugfix_key is only valid when category is bugfix`);
  }

  const ticketId = optionalString(record, "ticket_id", label);
  const ticketStatusRaw = optionalString(record, "ticket_status", label);
  if ((ticketId === null) !== (ticketStatusRaw === null)) {
    throw new Error(`${label} ticket_id and ticket_status must both be set or both be null`);
  }

  const cost = requiredCost(record, "cost_usd", label);

  return {
    turn_id: turnId,
    session_id: requiredString(record, "session_id", label),
    business_id: requiredString(record, "business_id", label),
    started_at: requiredString(record, "started_at", label),
    model: requiredString(record, "model", label),
    input_tokens: requiredCount(record, "input_tokens", label),
    output_tokens: requiredCount(record, "output_tokens", label),
    cost_usd: cost.text,
    cents: cost.cents,
    team: requiredString(record, "team", label),
    category,
    feature_key: featureKey,
    bugfix_key: bugfixKey,
    ticket_id: ticketId,
    ticket_status: ticketStatusRaw === null ? null : oneOf(ticketStatusRaw, ticketStatusValues, `${label}.ticket_status`),
    outcome: oneOf(requiredString(record, "outcome", label), outcomeValues, `${label}.outcome`),
    tool_calls: parseToolCalls(record.tool_calls, label),
  };
}

export function parseSession(value: unknown): SessionRow {
  const record = asRecord(value, "session");
  const sessionId = requiredString(record, "session_id", "session");
  const label = `session ${sessionId}`;
  const ticketId = optionalString(record, "ticket_id", label);
  const ticketStatusRaw = optionalString(record, "ticket_status", label);
  if ((ticketId === null) !== (ticketStatusRaw === null)) {
    throw new Error(`${label} ticket_id and ticket_status must both be set or both be null`);
  }
  const cost = requiredCost(record, "cost_usd", label);
  return {
    session_id: sessionId,
    business_id: requiredString(record, "business_id", label),
    started_at: requiredString(record, "started_at", label),
    model: requiredString(record, "model", label),
    cost_usd: cost.text,
    cents: cost.cents,
    team: requiredString(record, "team", label),
    outcome: oneOf(requiredString(record, "outcome", label), outcomeValues, `${label}.outcome`),
    turn_count: requiredCount(record, "turn_count", label),
    ticket_id: ticketId,
    ticket_status: ticketStatusRaw === null ? null : oneOf(ticketStatusRaw, ticketStatusValues, `${label}.ticket_status`),
  };
}

export function parseDailySpend(value: unknown): IDailySpendRow {
  const record = asRecord(value, "trend day");
  const day = requiredString(record, "day", "trend day");
  assertReportDate(day);
  const label = `trend day ${day}`;
  return {
    day,
    cents: requiredCost(record, "cost_usd", label).cents,
    failureCents: requiredCost(record, "failure_cost_usd", label).cents,
  };
}

export function byTurnId(left: TurnRow, right: TurnRow): number {
  if (left.turn_id < right.turn_id) return -1;
  if (left.turn_id > right.turn_id) return 1;
  return 0;
}

export function bySessionId(left: SessionRow, right: SessionRow): number {
  if (left.session_id < right.session_id) return -1;
  if (left.session_id > right.session_id) return 1;
  return 0;
}
