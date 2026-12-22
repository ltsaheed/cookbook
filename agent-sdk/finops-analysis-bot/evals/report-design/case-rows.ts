import type { IReportView } from "./chart-reader.js";
import type { IRawDay, RawSession, RawToolCall, RawTurn } from "./oracle.js";

/** The report day, with the trend labels written out so the evals do not reuse the report's date code. */
export interface IReportDay {
  date: string;
  trend: readonly { day: string; label: string }[];
}

/**
 * correct:   ordinary days. Every figure and chart must be right.
 * missing:   data is absent. The chart must say so and draw no bar.
 * distorted: valid rows that are extreme or lopsided. The design must hold.
 * malformed: invalid rows. The report must refuse to render at all.
 */
export type CaseGroup = "correct" | "missing" | "distorted" | "malformed";

interface ICaseBase {
  id: string;
  group: CaseGroup;
  description: string;
}

export interface IRenderCase extends ICaseBase {
  kind: "renders";
  turns: RawTurn[];
  sessions: RawSession[];
  /** Earlier trend days. A day left out must show as zero. */
  history?: IRawDay[];
  /** Defaults to DEFAULT_DAY. */
  day?: IReportDay;
  /** Headings of exactly the panels that must say they are empty. */
  empty: readonly string[];
  /** Proof the scenario happened. Returns one line per thing that is wrong. */
  facts?: (view: IReportView) => string[];
}

export interface IRejectCase extends ICaseBase {
  kind: "rejects";
  turns: unknown[];
  sessions: unknown[];
  /** The error must name the bad row and the rule it broke. */
  error: RegExp;
}

export type DesignCase = IRenderCase | IRejectCase;

const REPORT_DATE = "2026-11-29";
export const DEFAULT_DAY: IReportDay = {
  date: REPORT_DATE,
  trend: [
    { day: "2026-11-23", label: "Nov 23" },
    { day: "2026-11-24", label: "Nov 24" },
    { day: "2026-11-25", label: "Nov 25" },
    { day: "2026-11-26", label: "Nov 26" },
    { day: "2026-11-27", label: "Nov 27" },
    { day: "2026-11-28", label: "Nov 28" },
    { day: "2026-11-29", label: "Nov 29" },
  ],
};
/** Panel headings the cases refer to. */
export const TOP_FEATURES = "Top features";
export const TOP_BUGFIXES = "Top bugfixes";
export const OUTCOMES = "Turn spend by outcome";
export const FAILED_TURNS = "Costliest failed turns";
export const TICKETS = "Top tickets, in progress to failure";
export const ALL_PANELS = [
  "Cost by team",
  "Cost by model",
  "Cost by category",
  TOP_FEATURES,
  TOP_BUGFIXES,
  OUTCOMES,
  FAILED_TURNS,
  TICKETS,
  "Cost by tool",
];

export const BUSINESS_ID = "cursor";

export function id(prefix: string, index: number): string {
  return `${prefix}_${String(index).padStart(4, "0")}`;
}

export function turn(index: number, fields: Partial<RawTurn> = {}): RawTurn {
  return {
    turn_id: id("turn", index),
    session_id: "ses_0001",
    business_id: BUSINESS_ID,
    started_at: `${REPORT_DATE}T10:00:00.000Z`,
    model: "grok-4.7",
    input_tokens: 1000,
    output_tokens: 200,
    cost_usd: "1.00",
    team: "platform",
    category: "other",
    feature_key: null,
    bugfix_key: null,
    ticket_id: null,
    ticket_status: null,
    outcome: "success",
    tool_calls: [],
    ...fields,
  };
}

export function session(index: number, fields: Partial<RawSession> = {}): RawSession {
  return {
    session_id: id("ses", index),
    business_id: BUSINESS_ID,
    started_at: `${REPORT_DATE}T10:00:00.000Z`,
    model: "grok-4.7",
    cost_usd: "1.00",
    team: "platform",
    outcome: "success",
    turn_count: 1,
    ticket_id: null,
    ticket_status: null,
    ...fields,
  };
}

export function feature(key: string): Pick<RawTurn, "category" | "feature_key"> {
  return { category: "feature", feature_key: key };
}

export function bugfix(key: string): Pick<RawTurn, "category" | "bugfix_key"> {
  return { category: "bugfix", bugfix_key: key };
}

export function tool(
  name: string,
  costUsd: string,
  outcome: RawToolCall["outcome"] = "success",
): RawToolCall {
  return { name, cost_usd: costUsd, outcome };
}
