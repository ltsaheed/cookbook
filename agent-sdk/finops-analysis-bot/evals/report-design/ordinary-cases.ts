import { readSampleFile, type SampleFileName } from "../../bot/lib/sample.js";
import {
  ALL_PANELS,
  FAILED_TURNS,
  feature,
  OUTCOMES,
  session,
  TICKETS,
  tool,
  TOP_BUGFIXES,
  TOP_FEATURES,
  turn,
  type IRenderCase,
  type IReportDay,
} from "./case-rows.js";
import { barLabels, barRows } from "./chart-reader.js";
import { mixedDay, mixedSessions } from "./mixed-day.js";
import {
  rawSessionSchema,
  rawTurnSchema,
  type IRawDay,
  type RawSession,
  type RawTurn,
} from "./oracle.js";

const BUSY_DAY: IReportDay = {
  date: "2026-11-27",
  trend: [
    { day: "2026-11-21", label: "Nov 21" },
    { day: "2026-11-22", label: "Nov 22" },
    { day: "2026-11-23", label: "Nov 23" },
    { day: "2026-11-24", label: "Nov 24" },
    { day: "2026-11-25", label: "Nov 25" },
    { day: "2026-11-26", label: "Nov 26" },
    { day: "2026-11-27", label: "Nov 27" },
  ],
};
const BUSY_HISTORY: IRawDay[] = [
  { day: "2026-11-21", cost_usd: "412.00", failure_cost_usd: "111.24" },
  { day: "2026-11-22", cost_usd: "388.00", failure_cost_usd: "0.00" },
  { day: "2026-11-24", cost_usd: "1120.00", failure_cost_usd: "1120.00" },
  { day: "2026-11-25", cost_usd: "1286.00", failure_cost_usd: "0.01" },
  { day: "2026-11-26", cost_usd: "760.00", failure_cost_usd: "129.20" },
];

/** Ordinary days, and days with data missing. */
export const ordinaryCases: IRenderCase[] = [
  {
    id: "correct-sample-day",
    group: "correct",
    kind: "renders",
    description: "The committed sample day behind examples/standard-day. Every section has rows.",
    ...sample("day.json"),
    empty: [],
  },
  {
    id: "correct-high-volume-day",
    group: "correct",
    kind: "renders",
    description:
      "The committed busy day behind examples/high-volume-day, with six earlier days. Four-figure totals print with thousands separators and long lists end in an others row.",
    ...sample("high-volume-day.json"),
    day: BUSY_DAY,
    history: BUSY_HISTORY,
    empty: [],
    facts: (view) => {
      const total = view.charts.spend_by_team.total;
      const findings = total === "$1,527.78" ? [] : [`the total is ${total}`];
      if (barLabels(view, "failures_and_tickets", FAILED_TURNS).at(-1) !== "4 others") {
        findings.push("the failed turns past the fifth were not summed as others");
      }
      return findings;
    },
  },
  {
    id: "correct-mixed-day",
    group: "correct",
    kind: "renders",
    description:
      "Three models, all four categories, and six tickets that cover each branch of the in-progress to failure rule.",
    turns: mixedDay,
    sessions: mixedSessions,
    empty: [],
    facts: (view) => {
      const tickets = barLabels(view, "failures_and_tickets", TICKETS).join(",");
      return tickets === "T-2 (2 turns),T-3 (2 turns)" ? [] : [`tickets are ${tickets}`];
    },
  },
  {
    id: "correct-single-turn",
    group: "correct",
    kind: "renders",
    description: "One turn in one session. Each chart has one bar at full width and each share is 100.0%.",
    turns: [turn(1, { ...feature("canvas"), cost_usd: "3.33", tool_calls: [tool("Read", "0.02")] })],
    sessions: [session(1, { cost_usd: "3.33" })],
    empty: [TOP_BUGFIXES, FAILED_TURNS, TICKETS],
    facts: (view) => {
      const shares = [
        ...barRows(view, "spend_by_team", "Cost by team"),
        ...barRows(view, "spend_by_model", "Cost by model"),
        ...barRows(view, "tool_calls", "Cost by tool"),
      ].map((row) => row.share);
      return shares.every((share) => share === "100.0%") ? [] : ["a single row is not 100.0%"];
    },
  },
  {
    id: "missing-empty-day",
    group: "missing",
    kind: "renders",
    description:
      "No turns and no sessions. Every chart says so, no bar is drawn, and no average divides by zero.",
    turns: [],
    sessions: [],
    empty: ALL_PANELS,
    facts: (view) =>
      view.highlights.includes("Top anomaly: none") ? [] : ["the parent message names an anomaly"],
  },
  {
    id: "missing-sessions",
    group: "missing",
    kind: "renders",
    description:
      "Turns arrived but the session table is empty. The model reply leaves session cost out and the charts are unaffected.",
    turns: mixedDay,
    sessions: [],
    empty: [],
  },
  {
    id: "missing-turns",
    group: "missing",
    kind: "renders",
    description: "Sessions arrived but the turn table is empty. Session figures show and no turn chart is invented.",
    turns: [],
    sessions: mixedSessions,
    empty: ALL_PANELS,
  },
  {
    id: "missing-failures",
    group: "missing",
    kind: "renders",
    description: "Every turn succeeded. The failed-turn and ticket panels are empty and the failure bar is absent.",
    turns: mixedDay.map((row) => ({
      ...row,
      outcome: "success" as const,
      ticket_status: row.ticket_status === "failed" ? ("done" as const) : row.ticket_status,
    })),
    sessions: mixedSessions.map((row) => ({ ...row, outcome: "success" as const })),
    empty: [FAILED_TURNS, TICKETS],
    facts: (view) => {
      const failed = barRows(view, "failures_and_tickets", OUTCOMES)[1];
      return failed?.barWidth === 0 ? [] : ["a day with no failures drew a failure bar"];
    },
  },
  {
    id: "missing-optional-fields",
    group: "missing",
    kind: "renders",
    description:
      "No feature, bugfix, ticket, or tool call on any turn. Those panels are empty and the parent message names the failed turn as the anomaly.",
    turns: [
      turn(1, { category: "investigation", cost_usd: "2.00" }),
      turn(2, { category: "other", team: "agents", cost_usd: "1.00", outcome: "failure" }),
    ],
    sessions: [session(1, { cost_usd: "3.00", turn_count: 2 })],
    empty: [TOP_FEATURES, TOP_BUGFIXES, TICKETS, "Cost by tool"],
    facts: (view) =>
      view.highlights.includes("Top anomaly: failed turn turn_0002, $1.00")
        ? []
        : ["the parent message does not fall back to the failed turn"],
  },
];

function sample(name: SampleFileName): { turns: RawTurn[]; sessions: RawSession[] } {
  const file = readSampleFile(name);
  return {
    turns: rawTurnSchema.array().parse(file.turns),
    sessions: rawSessionSchema.array().parse(file.sessions),
  };
}
