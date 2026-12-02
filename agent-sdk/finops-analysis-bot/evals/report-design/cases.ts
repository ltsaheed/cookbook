import { readSampleFile, type SampleFileName } from "../../bot/lib/sample.js";
import type { SectionId } from "../../bot/lib/theme.js";
import type { ReportView, SectionView } from "./layout.js";
import type { RawSession, RawToolCall, RawTurn } from "./oracle.js";

/**
 * A report day, with the date as the cover writes it and its UTC window.
 * These are written out so the evals do not reuse the report's date code.
 */
export type ReportDay = { date: string; written: string; window: string };

export const REPORT_DATE = "2026-11-29";
export const DEFAULT_DAY: ReportDay = {
  date: REPORT_DATE,
  written: "Sunday, 29 November 2026",
  window: "2026-11-29 00:00 to 2026-11-30 00:00",
};
const BUSY_DAY: ReportDay = {
  date: "2026-11-27",
  written: "Friday, 27 November 2026",
  window: "2026-11-27 00:00 to 2026-11-28 00:00",
};
export const BUSINESS_ID = "cursor";
/** What the report prints for that id. Written out, not read from theme.ts. */
export const BUSINESS_LABEL = "Grok Build";

/**
 * correct:   ordinary days. Every figure, table, and chart must be right.
 * missing:   data is absent. The section must say so and draw no chart.
 * distorted: valid rows that are extreme or lopsided. The design must hold.
 * malformed: invalid rows. The report must refuse to render at all.
 */
export type CaseGroup = "correct" | "missing" | "distorted" | "malformed";

type CaseBase = {
  id: string;
  group: CaseGroup;
  description: string;
};

export type RenderCase = CaseBase & {
  kind: "renders";
  turns: RawTurn[];
  sessions: RawSession[];
  /** Defaults to DEFAULT_DAY. */
  day?: ReportDay;
  /** Exactly these sections must print "No rows." */
  empty: SectionId[];
  minPages?: number;
  /** Proof the scenario happened. Returns one line per thing that is wrong. */
  facts?: (view: ReportView) => string[];
};

export type RejectCase = CaseBase & {
  kind: "rejects";
  turns: unknown[];
  sessions: unknown[];
  /** The error must name the bad row and the rule it broke. */
  error: RegExp;
};

export type DesignCase = RenderCase | RejectCase;

const ALL_SECTIONS: SectionId[] = [
  "model_spend",
  "cost_per_category",
  "cost_per_feature",
  "cost_per_bugfix",
  "breakdown_by_team",
  "expenditure_on_failures",
  "tool_calls",
  "ticket_in_progress_to_failure",
];

function id(prefix: string, index: number): string {
  return `${prefix}_${String(index).padStart(4, "0")}`;
}

function turn(index: number, fields: Partial<RawTurn> = {}): RawTurn {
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

function session(index: number, fields: Partial<RawSession> = {}): RawSession {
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

function feature(key: string): Pick<RawTurn, "category" | "feature_key"> {
  return { category: "feature", feature_key: key };
}

function bugfix(key: string): Pick<RawTurn, "category" | "bugfix_key"> {
  return { category: "bugfix", bugfix_key: key };
}

function tool(name: string, costUsd: string, outcome: RawToolCall["outcome"] = "success"): RawToolCall {
  return { name, cost_usd: costUsd, outcome };
}

function section(view: ReportView, sectionId: SectionId): SectionView | undefined {
  return view.sections.find((item) => item.id === sectionId);
}

function barWidths(view: ReportView, sectionId: SectionId): number[] {
  return section(view, sectionId)?.bars.map((bar) => bar.bar?.width ?? 0) ?? [];
}

function sample(name: SampleFileName): { turns: RawTurn[]; sessions: RawSession[] } {
  const file = readSampleFile(name);
  return { turns: file.turns as RawTurn[], sessions: file.sessions as RawSession[] };
}

const mixedDay: RawTurn[] = [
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

const mixedSessions: RawSession[] = [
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

const LONG = "payments-reconciliation-and-ledger-export-pipeline-for-enterprise-billing-accounts-Zürich-région";

function manyRows(): { turns: RawTurn[]; sessions: RawSession[] } {
  const models = ["grok-4.7", "claude-opus-5.5", "gpt-5.6-sol", "gemini-4-neon", "composer-2.5"];
  const turns: RawTurn[] = [];
  for (let index = 1; index <= 90; index += 1) {
    const failed = index % 2 === 0;
    turns.push(
      turn(index, {
        model: models[index % models.length],
        team: `team-${String(index).padStart(2, "0")}`,
        cost_usd: (index * 0.37).toFixed(2),
        outcome: failed ? "failure" : "success",
        // Each ticket gets an in-progress turn and then a failed one.
        ticket_id: `T-${Math.ceil(index / 2)}`,
        ticket_status: "in_progress",
        session_id: id("ses", Math.ceil(index / 3)),
        tool_calls: [tool(`tool-${String(index).padStart(2, "0")}`, (index * 0.01).toFixed(2))],
        ...(index % 3 === 0 ? bugfix(`bug-${index}`) : feature(`feature-${index}`)),
      }),
    );
  }
  const sessions = Array.from({ length: 30 }, (_, index) =>
    session(index + 1, { cost_usd: ((index + 1) * 1.11).toFixed(2), turn_count: 3 }),
  );
  return { turns, sessions };
}

const renderCases: RenderCase[] = [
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
      "The committed busy day behind examples/high-volume-day. Four-figure totals print with thousands separators and a table runs over a page.",
    ...sample("high-volume-day.json"),
    day: BUSY_DAY,
    empty: [],
    facts: (view) => {
      const findings: string[] = [];
      const turnSpend = view.cover.tiles[0]?.value.value;
      if (turnSpend !== "$1,527.78") findings.push(`the cover shows turn spend ${turnSpend}`);
      if (!view.sections.some((item) => item.headerRows > 1)) findings.push("no table ran over a page");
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
      const tickets = section(view, "ticket_in_progress_to_failure")?.rows.map((row) => row[0]);
      return tickets?.join(",") === "T-2,T-3" ? [] : [`ticket rows are ${tickets?.join(",")}, expected T-2,T-3`];
    },
  },
  {
    id: "correct-single-turn",
    group: "correct",
    kind: "renders",
    description: "One turn in one session. Each chart has one bar at full width and each share is 100.0%.",
    turns: [turn(1, { ...feature("canvas"), cost_usd: "3.33", tool_calls: [tool("Read", "0.02")] })],
    sessions: [session(1, { cost_usd: "3.33" })],
    empty: ["cost_per_bugfix", "expenditure_on_failures", "ticket_in_progress_to_failure"],
    facts: (view) => {
      const shares = view.sections.flatMap((item) => item.rows.map((row) => row.at(-1) ?? ""));
      return shares.filter((value) => value.endsWith("%")).every((value) => value === "100.0%")
        ? []
        : ["a single row did not print a 100.0% share"];
    },
  },
  {
    id: "missing-empty-day",
    group: "missing",
    kind: "renders",
    description: "No turns and no sessions. Every table says so, no bar is drawn, and no average divides by zero.",
    turns: [],
    sessions: [],
    empty: ALL_SECTIONS,
    facts: (view) => (view.marks.some((mark) => mark.role === "bar") ? ["an empty day drew a bar"] : []),
  },
  {
    id: "missing-sessions",
    group: "missing",
    kind: "renders",
    description:
      "Turns arrived but the session table is empty. Session tiles read zero and turn charts are unaffected.",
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
    empty: ALL_SECTIONS,
  },
  {
    id: "missing-failures",
    group: "missing",
    kind: "renders",
    description: "Every turn succeeded. The failure and ticket tables are empty and the failure bar is absent.",
    turns: mixedDay.map((row) => ({
      ...row,
      outcome: "success" as const,
      ticket_status: row.ticket_status === "failed" ? ("done" as const) : row.ticket_status,
    })),
    sessions: mixedSessions.map((row) => ({ ...row, outcome: "success" as const })),
    empty: ["expenditure_on_failures", "ticket_in_progress_to_failure"],
    facts: (view) => {
      const widths = barWidths(view, "expenditure_on_failures");
      return widths[1] === 0 ? [] : [`failure bar is ${widths[1]} wide on a day with no failures`];
    },
  },
  {
    id: "missing-optional-fields",
    group: "missing",
    kind: "renders",
    description:
      "No feature, bugfix, ticket, or tool call on any turn. Those four sections are empty and a failed turn prints ticket none.",
    turns: [
      turn(1, { category: "investigation", cost_usd: "2.00" }),
      turn(2, { category: "other", team: "agents", cost_usd: "1.00", outcome: "failure" }),
    ],
    sessions: [session(1, { cost_usd: "3.00", turn_count: 2 })],
    empty: ["cost_per_feature", "cost_per_bugfix", "tool_calls", "ticket_in_progress_to_failure"],
    facts: (view) => {
      const ticket = section(view, "expenditure_on_failures")?.rows[0]?.[3];
      return ticket === "none" ? [] : [`failed turn without a ticket printed ${ticket}`];
    },
  },
  {
    id: "distorted-outlier",
    group: "distorted",
    kind: "renders",
    description:
      "One $25,000 turn beside twelve one-cent turns and a free one. Small amounts keep a visible bar and a zero amount gets none.",
    turns: [
      turn(1, {
        ...feature("migration"),
        team: "data",
        model: "claude-opus-5.5",
        cost_usd: "25000.00",
        tool_calls: [tool("Shell", "900.00")],
      }),
      ...Array.from({ length: 12 }, (_, index) =>
        turn(index + 2, {
          ...feature(`tweak-${index + 1}`),
          team: `team-${index + 1}`,
          cost_usd: "0.01",
          tool_calls: [tool(`tool-${index + 1}`, "0.01")],
        }),
      ),
      turn(14, { category: "other", team: "idle", model: "composer-2.5", cost_usd: "0.00" }),
    ],
    sessions: [session(1, { cost_usd: "25000.12", turn_count: 14 })],
    empty: ["cost_per_bugfix", "expenditure_on_failures", "ticket_in_progress_to_failure"],
    facts: (view) => {
      const widths = barWidths(view, "breakdown_by_team");
      const findings: string[] = [];
      if (!widths.includes(1)) findings.push("no one-cent team kept a 1pt bar");
      if (widths.at(-1) !== 0) findings.push("the zero-cost team drew a bar");
      return findings;
    },
  },
  {
    id: "distorted-zero-cost",
    group: "distorted",
    kind: "renders",
    description: "Every cost is zero. Rows are listed, every share is 0.0%, and no bar is drawn.",
    turns: [
      turn(1, { ...feature("canvas"), cost_usd: "0.00", tool_calls: [tool("Read", "0")] }),
      turn(2, {
        ...bugfix("login-loop"),
        team: "identity",
        cost_usd: "0",
        outcome: "failure",
        ticket_id: "T-1",
        ticket_status: "in_progress",
      }),
    ],
    sessions: [session(1, { cost_usd: "0.00", turn_count: 2, outcome: "failure" })],
    empty: [],
    facts: (view) => (view.marks.some((mark) => mark.role === "bar") ? ["a zero-cost day drew a bar"] : []),
  },
  {
    id: "distorted-ties",
    group: "distorted",
    kind: "renders",
    description: "Every key costs the same and arrives in reverse order. Rows sort by key and bars are equal.",
    turns: ["delta", "charlie", "bravo", "alpha"].map((name, index) =>
      turn(4 - index, {
        ...feature(name),
        team: name,
        model: `model-${name}`,
        cost_usd: "2.50",
        outcome: "failure",
        tool_calls: [tool(name, "0.10")],
      }),
    ),
    sessions: [session(2, { cost_usd: "5.00" }), session(1, { cost_usd: "5.00" })],
    empty: ["cost_per_bugfix", "ticket_in_progress_to_failure"],
    facts: (view) => {
      const teams = section(view, "breakdown_by_team")
        ?.rows.map((row) => row[0])
        .join(",");
      const widths = new Set(barWidths(view, "breakdown_by_team"));
      const findings: string[] = [];
      if (teams !== "alpha,bravo,charlie,delta") findings.push(`tied teams printed as ${teams}`);
      if (widths.size !== 1) findings.push("tied teams drew bars of different widths");
      return findings;
    },
  },
  {
    id: "distorted-long-labels",
    group: "distorted",
    kind: "renders",
    description: "Ninety-character names, ids, and keys. Each is cut to its column and nothing runs into the next one.",
    turns: [
      turn(1, {
        turn_id: `turn-${LONG}`,
        session_id: `ses-${LONG}`,
        model: `model-${LONG}`,
        team: `team-${LONG}`,
        ...feature(`feature-${LONG}`),
        cost_usd: "12.00",
        outcome: "failure",
        ticket_id: `TICKET-${LONG}`,
        ticket_status: "in_progress",
        tool_calls: [tool(`tool-${LONG}`, "0.50")],
      }),
      turn(2, { ...bugfix(`bugfix-${LONG}`), team: `squad-${LONG}`, cost_usd: "3.00" }),
    ],
    sessions: [session(1, { session_id: `ses-${LONG}`, cost_usd: "15.00", turn_count: 2 })],
    empty: [],
    facts: (view) => {
      const cut = view.marks.filter((mark) => mark.kind === "text" && mark.value.endsWith("..."));
      return cut.length >= 10 ? [] : [`only ${cut.length} long labels were cut`];
    },
  },
  {
    id: "distorted-undrawable-labels",
    group: "distorted",
    kind: "renders",
    description:
      "Names with CJK, emoji, a tab, and a line break. Helvetica cannot draw them, so each such character prints as ? and the row stays on one line.",
    turns: [
      turn(1, {
        ...feature("検索-改善"),
        team: "データ基盤",
        model: "grok-4.7 🚀",
        cost_usd: "5.00",
        outcome: "failure",
        ticket_id: "T-1\nT-2",
        ticket_status: "in_progress",
        tool_calls: [tool("Shell\tfast", "0.20")],
      }),
      turn(2, { ...bugfix("naïve-café"), team: "Zürich", cost_usd: "2.00" }),
    ],
    sessions: [session(1, { cost_usd: "7.00", turn_count: 2 })],
    empty: [],
    facts: (view) => {
      const teams = section(view, "breakdown_by_team")?.rows.map((row) => row[0]);
      return teams?.join(",") === "?????,Zürich" ? [] : [`teams printed as ${teams?.join(",")}`];
    },
  },
  {
    id: "distorted-many-rows",
    group: "distorted",
    kind: "renders",
    description:
      "Ninety teams, sixty features, thirty bugfixes, ninety tools, and forty-five tickets. Tables cross pages, repeat their header row, and stay inside the page.",
    ...manyRows(),
    empty: [],
    minPages: 6,
    facts: (view) => {
      const teams = section(view, "breakdown_by_team");
      return (teams?.headerRows ?? 0) > 1 ? [] : ["the team table did not cross a page"];
    },
  },
  {
    id: "distorted-all-failures",
    group: "distorted",
    kind: "renders",
    description: "Every turn failed. Failure share is 100.0% and the success bar is absent.",
    turns: mixedDay.map((row) => ({ ...row, outcome: "failure" as const })),
    sessions: mixedSessions.map((row) => ({ ...row, outcome: "failure" as const })),
    empty: [],
    facts: (view) => {
      const failures = section(view, "expenditure_on_failures");
      const findings: string[] = [];
      if (barWidths(view, "expenditure_on_failures")[0] !== 0) findings.push("the success bar was drawn");
      if (!failures?.tiles[0]?.note.value.startsWith("100.0%")) findings.push("failure share is not 100.0%");
      return findings;
    },
  },
  {
    id: "distorted-session-turn-mismatch",
    group: "distorted",
    kind: "renders",
    description:
      "Sessions cost far more than their turns, one session has no turns, and one turn has no session. Turn charts use turn cost only.",
    turns: [
      turn(1, { ...feature("canvas"), cost_usd: "1.00", session_id: "ses_0001" }),
      turn(2, { ...bugfix("login-loop"), cost_usd: "2.00", session_id: "ses_9999", team: "identity" }),
    ],
    sessions: [
      session(1, { cost_usd: "250.00", turn_count: 40, outcome: "failure" }),
      session(2, { cost_usd: "75.50", turn_count: 0, team: "agents" }),
    ],
    empty: ["expenditure_on_failures", "tool_calls", "ticket_in_progress_to_failure"],
    facts: (view) => {
      const [turnSpend, sessionSpend] = view.cover.tiles.map((tile) => tile.value.value);
      return turnSpend === "$3.00" && sessionSpend === "$325.50"
        ? []
        : [`the cover shows turn spend ${turnSpend} and session spend ${sessionSpend}`];
    },
  },
  {
    id: "distorted-rounding",
    group: "distorted",
    kind: "renders",
    description:
      "Sub-cent costs and three equal thirds. Each cost rounds half up to a cent first, and shares that cannot sum to 100.0% stay within rounding.",
    turns: [
      turn(1, { ...feature("a"), team: "a", cost_usd: "0.004" }),
      turn(2, { ...feature("b"), team: "b", cost_usd: "0.005" }),
      turn(3, { ...feature("c"), team: "c", cost_usd: "0.014999" }),
      turn(4, {
        ...feature("d"),
        team: "d",
        cost_usd: "0.333333",
        tool_calls: [tool("Read", "0.333"), tool("Grep", "0.333"), tool("Shell", "0.333")],
      }),
    ],
    sessions: [session(1, { cost_usd: "0.357332", turn_count: 4 })],
    empty: ["cost_per_bugfix", "expenditure_on_failures", "ticket_in_progress_to_failure"],
    facts: (view) => {
      const costs = section(view, "breakdown_by_team")
        ?.rows.map((row) => `${row[0]}=${row[2]}`)
        .join(",");
      return costs === "d=$0.33,b=$0.01,c=$0.01,a=$0.00" ? [] : [`team costs printed as ${costs}`];
    },
  },
  {
    id: "distorted-large-numbers",
    group: "distorted",
    kind: "renders",
    description: "Nine-figure costs and ten-figure token counts. Every number still fits its cell.",
    turns: [
      turn(1, {
        ...feature("canvas"),
        cost_usd: "999999999.99",
        input_tokens: 2_000_000_000,
        output_tokens: 1_999_999_999,
        outcome: "failure",
        ticket_id: "T-1",
        ticket_status: "in_progress",
        tool_calls: [tool("Shell", "123456789.01")],
      }),
      turn(2, {
        ...feature("canvas"),
        cost_usd: "888888888.88",
        input_tokens: 2_000_000_000,
        output_tokens: 1_999_999_999,
      }),
    ],
    sessions: [session(1, { cost_usd: "1888888888.87", turn_count: 2, outcome: "failure" })],
    empty: ["cost_per_bugfix"],
  },
];

const goodTurn = turn(1, {
  ...feature("canvas"),
  ticket_id: "T-1",
  ticket_status: "done",
  tool_calls: [tool("Read", "0.02")],
});
const goodSession = session(1);

/** One bad turn beside a good one, so the error can only come from the bad row. */
function badTurn(caseId: string, description: string, fields: Record<string, unknown>, error: RegExp): RejectCase {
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

function badSession(caseId: string, description: string, fields: Record<string, unknown>, error: RegExp): RejectCase {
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

const rejectCases: RejectCase[] = [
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

export const designCases: DesignCase[] = [...renderCases, ...rejectCases];
