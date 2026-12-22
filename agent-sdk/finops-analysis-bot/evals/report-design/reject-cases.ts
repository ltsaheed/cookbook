import { feature, session, tool, turn, type IRejectCase } from "./case-rows.js";

const goodTurn = turn(1, {
  ...feature("canvas"),
  ticket_id: "T-1",
  ticket_status: "done",
  tool_calls: [tool("Read", "0.02")],
});
const goodSession = session(1);

/** One bad turn beside a good one, so the error can only come from the bad row. */
function badTurn(caseId: string, description: string, fields: Record<string, unknown>, error: RegExp): IRejectCase {
  return {
    id: `malformed-${caseId}`,
    group: "malformed",
    kind: "rejects",
    description,
    turns: [goodTurn, { ...turn(2), ...fields }],
    sessions: [goodSession],
    error,
  };
}

function badSession(caseId: string, description: string, fields: Record<string, unknown>, error: RegExp): IRejectCase {
  return {
    id: `malformed-${caseId}`,
    group: "malformed",
    kind: "rejects",
    description,
    turns: [goodTurn],
    sessions: [goodSession, { ...session(2), ...fields }],
    error,
  };
}

export const rejectCases: IRejectCase[] = [
  badTurn(
    "feature-without-key",
    "A feature turn with no feature key cannot be placed in the feature chart.",
    { category: "feature" },
    /turn_0002 category feature requires feature_key/,
  ),
  badTurn(
    "bugfix-without-key",
    "A bugfix turn with no bugfix key cannot be placed in the bugfix chart.",
    { category: "bugfix" },
    /turn_0002 category bugfix requires bugfix_key/,
  ),
  badTurn(
    "stray-feature-key",
    "A feature key on a turn that is not a feature would be counted in the wrong chart.",
    { category: "other", feature_key: "canvas" },
    /turn_0002 feature_key is only valid when category is feature/,
  ),
  badTurn(
    "unknown-category",
    "A category outside the allowed list must not become a new chart row.",
    { category: "refactor" },
    /turn_0002\.category must be one of/,
  ),
  badTurn(
    "unknown-outcome",
    "An outcome that is neither success nor failure cannot be split into either bar.",
    { outcome: "partial" },
    /turn_0002\.outcome must be one of/,
  ),
  badTurn(
    "unknown-ticket-status",
    "A ticket status outside the allowed list cannot be judged in progress or failed.",
    { ticket_id: "T-9", ticket_status: "blocked" },
    /turn_0002\.ticket_status must be one of/,
  ),
  badTurn(
    "ticket-without-status",
    "A ticket id with no status cannot be judged in progress or failed.",
    { ticket_id: "T-9" },
    /turn_0002 ticket_id and ticket_status must both be set or both be null/,
  ),
  badTurn(
    "status-without-ticket",
    "A ticket status with no ticket id has no ticket row to belong to.",
    { ticket_status: "in_progress" },
    /turn_0002 ticket_id and ticket_status must both be set or both be null/,
  ),
  badTurn(
    "cost-with-comma",
    "A cost with a decimal comma must not be read as a different amount.",
    { cost_usd: "12,50" },
    /turn_0002\.cost_usd: Invalid USD amount: 12,50/,
  ),
  badTurn(
    "cost-in-exponent-form",
    "A cost in exponent form must not be read as a different amount.",
    { cost_usd: "1e3" },
    /turn_0002\.cost_usd: Invalid USD amount: 1e3/,
  ),
  badTurn(
    "cost-with-currency-sign",
    "A cost that carries a currency sign is not a decimal.",
    { cost_usd: "$5.00" },
    /turn_0002\.cost_usd: Invalid USD amount: \$5\.00/,
  ),
  badTurn(
    "cost-as-number",
    "A cost that arrives as a float has already lost precision.",
    { cost_usd: 1.5 },
    /turn_0002\.cost_usd must be a non-empty string/,
  ),
  badTurn(
    "cost-missing",
    "A turn with no cost cannot be charted as zero.",
    { cost_usd: null },
    /turn_0002\.cost_usd must be a non-empty string/,
  ),
  badTurn(
    "negative-cost",
    "A negative cost would draw no bar and push the other shares over 100%.",
    { cost_usd: "-4.00" },
    /turn_0002\.cost_usd must not be negative/,
  ),
  badTurn(
    "negative-tokens",
    "A negative token count would lower a model's token total.",
    { input_tokens: -500 },
    /turn_0002\.input_tokens must not be negative/,
  ),
  badTurn(
    "fractional-tokens",
    "A token count must be a whole number.",
    { output_tokens: 12.5 },
    /turn_0002\.output_tokens must be an integer/,
  ),
  badTurn(
    "missing-team",
    "A turn with no team cannot be placed in the team chart.",
    { team: "" },
    /turn_0002\.team must be a non-empty string/,
  ),
  badTurn(
    "missing-model",
    "A turn with no model cannot be placed in the model chart.",
    { model: null },
    /turn_0002\.model must be a non-empty string/,
  ),
  badTurn(
    "tool-calls-not-a-list",
    "Tool calls that are not a list cannot be summed by tool.",
    { tool_calls: { name: "Read" } },
    /turn_0002\.tool_calls must be an array/,
  ),
  badTurn(
    "tool-call-without-name",
    "A tool call with no name cannot be placed in the tool chart.",
    { tool_calls: [{ cost_usd: "0.01", outcome: "success" }] },
    /turn_0002\.tool_calls\[0\]\.name must be a non-empty string/,
  ),
  badTurn(
    "tool-call-negative-cost",
    "A negative tool cost would draw no bar and distort the tool shares.",
    { tool_calls: [tool("Read", "-0.01")] },
    /turn_0002\.tool_calls\[0\]\.cost_usd must not be negative/,
  ),
  {
    id: "malformed-duplicate-turn",
    group: "malformed",
    kind: "rejects",
    description: "The same turn twice, as a join that fans out would return it. Charting it would double its cost.",
    turns: [goodTurn, goodTurn],
    sessions: [goodSession],
    error: /Duplicate turn_id turn_0001/,
  },
  {
    id: "malformed-turn-not-an-object",
    group: "malformed",
    kind: "rejects",
    description: "A row that is not an object at all.",
    turns: [goodTurn, null],
    sessions: [goodSession],
    error: /turn must be an object/,
  },
  badSession(
    "session-negative-cost",
    "A negative session cost would lower the session total.",
    { cost_usd: "-1.00" },
    /ses_0002\.cost_usd must not be negative/,
  ),
  badSession(
    "session-unknown-outcome",
    "A session outcome that is neither success nor failure.",
    { outcome: "timeout" },
    /ses_0002\.outcome must be one of/,
  ),
  badSession(
    "session-fractional-turn-count",
    "A session turn count must be a whole number.",
    { turn_count: 2.5 },
    /ses_0002\.turn_count must be an integer/,
  ),
  {
    id: "malformed-duplicate-session",
    group: "malformed",
    kind: "rejects",
    description: "The same session twice. Charting it would double the session total.",
    turns: [goodTurn],
    sessions: [goodSession, goodSession],
    error: /Duplicate session_id ses_0001/,
  },
];
