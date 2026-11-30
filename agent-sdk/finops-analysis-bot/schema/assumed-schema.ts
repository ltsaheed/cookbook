/**
 * ASSUMED OTEL SCHEMA
 *
 * This is the only file to edit when the real Supabase tables or columns
 * differ from this template. SQL scripts interpolate `name` from here.
 * They do not contain physical table or column names of their own.
 *
 * Logical aliases in those scripts (`turn_id`, `cost_usd`, and the rest)
 * stay stable. Sample JSON uses the logical names too.
 *
 * Assumed types are the `ddl` strings. A 20:00 UTC report reads one
 * complete UTC day from `started_at`.
 */

export const categoryValues = ["feature", "bugfix", "investigation", "other"] as const;
export const outcomeValues = ["success", "failure"] as const;
export const ticketStatusValues = ["in_progress", "failed", "done", "cancelled"] as const;
export const toolOutcomeValues = ["success", "failure"] as const;

export type Category = (typeof categoryValues)[number];
export type Outcome = (typeof outcomeValues)[number];
export type TicketStatus = (typeof ticketStatusValues)[number];
export type ToolOutcome = (typeof toolOutcomeValues)[number];

export type PhysicalColumn = {
  readonly name: string;
  readonly ddl: string;
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export function ident(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Refusing unsafe SQL identifier: ${name}`);
  }
  return name;
}

export const assumedSchema = {
  turns: {
    table: "otel_turn_run",
    columns: {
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
    },
  },
  sessions: {
    table: "otel_session_run",
    columns: {
      sessionId: { name: "session_id", ddl: "text primary key" },
      businessId: { name: "business_id", ddl: "text not null" },
      startedAt: { name: "started_at", ddl: "timestamptz not null" },
      model: { name: "model", ddl: "text not null" },
      costUsd: { name: "cost_usd", ddl: "numeric(14, 6) not null" },
      team: { name: "team", ddl: "text not null" },
      outcome: { name: "outcome", ddl: "text not null" },
      turnCount: { name: "turn_count", ddl: "integer not null" },
      ticketId: { name: "ticket_id", ddl: "text" },
      ticketStatus: { name: "ticket_status", ddl: "text" },
    },
  },
} as const;

export type AssumedSchema = typeof assumedSchema;

export type TurnColumn = keyof typeof assumedSchema.turns.columns;
export type SessionColumn = keyof typeof assumedSchema.sessions.columns;
