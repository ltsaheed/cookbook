import { bugfix, feature, session, tool, turn } from "./case-rows.js";
import type { RawSession, RawTurn } from "./oracle.js";

/** Three models, all four categories, and six tickets, one per branch of the ticket rule. */
export const mixedDay: RawTurn[] = [
  turn(1, {
    ...feature("canvas"),
    team: "editor",
    cost_usd: "4.20",
    ticket_id: "T-1",
    ticket_status: "done",
    tool_calls: [tool("Read", "0.03"), tool("Shell", "0.10")],
  }),
  turn(2, {
    ...feature("canvas"),
    team: "editor",
    cost_usd: "1.80",
    ticket_id: "T-1",
    ticket_status: "done",
    tool_calls: [tool("Grep", "0.01")],
  }),
  turn(3, {
    ...feature("cloud-agent"),
    team: "agents",
    model: "claude-opus-5.5",
    cost_usd: "7.35",
    input_tokens: 9000,
    output_tokens: 1200,
    ticket_id: "T-2",
    ticket_status: "in_progress",
    session_id: "ses_0002",
  }),
  // Fails by outcome while its ticket is in progress: T-2 counts.
  turn(4, {
    ...feature("cloud-agent"),
    team: "agents",
    model: "claude-opus-5.5",
    cost_usd: "2.65",
    outcome: "failure",
    ticket_id: "T-2",
    ticket_status: "in_progress",
    session_id: "ses_0002",
    tool_calls: [tool("Shell", "0.25", "failure")],
  }),
  turn(5, {
    ...bugfix("login-loop"),
    team: "identity",
    cost_usd: "0.90",
    ticket_id: "T-3",
    ticket_status: "in_progress",
    session_id: "ses_0003",
  }),
  // Fails by ticket status on a turn that succeeded: T-3 counts.
  turn(6, {
    ...bugfix("login-loop"),
    team: "identity",
    cost_usd: "0.60",
    ticket_id: "T-3",
    ticket_status: "failed",
    session_id: "ses_0003",
  }),
  // A failure with no in-progress turn that day: T-4 does not count.
  turn(7, {
    ...bugfix("flaky-ci"),
    team: "platform",
    model: "gpt-5.6-sol",
    cost_usd: "3.10",
    outcome: "failure",
    ticket_id: "T-4",
    ticket_status: "failed",
    session_id: "ses_0004",
  }),
  // In progress with no failure: T-5 does not count.
  turn(8, {
    category: "investigation",
    team: "platform",
    model: "gpt-5.6-sol",
    cost_usd: "1.25",
    ticket_id: "T-5",
    ticket_status: "in_progress",
    session_id: "ses_0004",
    tool_calls: [tool("WebSearch", "0.40")],
  }),
  turn(9, { category: "investigation", team: "agents", cost_usd: "0.75", outcome: "failure", session_id: "ses_0005" }),
  turn(10, {
    category: "other",
    team: "editor",
    cost_usd: "0.05",
    ticket_id: "T-6",
    ticket_status: "cancelled",
    session_id: "ses_0005",
  }),
];

export const mixedSessions: RawSession[] = [
  session(1, { cost_usd: "6.00", team: "editor", turn_count: 2, ticket_id: "T-1", ticket_status: "done" }),
  session(2, {
    cost_usd: "10.00",
    team: "agents",
    model: "claude-opus-5.5",
    outcome: "failure",
    turn_count: 2,
    ticket_id: "T-2",
    ticket_status: "in_progress",
  }),
  session(3, { cost_usd: "1.50", team: "identity", turn_count: 2, ticket_id: "T-3", ticket_status: "failed" }),
  session(4, { cost_usd: "4.35", team: "platform", model: "gpt-5.6-sol", outcome: "failure", turn_count: 2 }),
  session(5, { cost_usd: "0.80", team: "agents", turn_count: 2 }),
];
