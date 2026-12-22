import {
  bugfix,
  FAILED_TURNS,
  feature,
  id,
  OUTCOMES,
  session,
  TICKETS,
  tool,
  TOP_BUGFIXES,
  turn,
  type IRenderCase,
} from "./case-rows.js";
import { barLabels, barRows } from "./chart-reader.js";
import { mixedDay, mixedSessions } from "./mixed-day.js";
import type { RawSession, RawTurn } from "./oracle.js";

const LONG = "payments-reconciliation-and-ledger-export-pipeline-for-enterprise-billing-accounts-Zürich-région";

/** Valid rows that are extreme or lopsided. */
export const distortedCases: IRenderCase[] = [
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
    empty: [TOP_BUGFIXES, FAILED_TURNS, TICKETS],
    facts: (view) => {
      const team = barRows(view, "spend_by_team", "Cost by team");
      const findings = team[1]?.barWidth === 4 ? [] : ["a one-cent team has no visible bar"];
      if (team.at(-1)?.label !== "4 others") {
        findings.push("the teams past the tenth were not summed as others");
      }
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
    facts: (view) =>
      Object.values(view.charts).some((chart) => chart.elements.some((item) => item.role === "bar"))
        ? ["a zero-cost day drew a bar"]
        : [],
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
    empty: [TOP_BUGFIXES, TICKETS],
    facts: (view) => {
      const team = barRows(view, "spend_by_team", "Cost by team");
      const names = team.map((row) => row.label).join(",");
      const findings = names === "alpha,bravo,charlie,delta" ? [] : [`tied teams are ${names}`];
      if (new Set(team.map((row) => row.barWidth)).size !== 1) {
        findings.push("tied teams drew bars of different widths");
      }
      return findings;
    },
  },
  {
    id: "distorted-long-labels",
    group: "distorted",
    kind: "renders",
    description:
      "Ninety-character names, ids, and keys. Each is cut to its column and nothing runs into the bar.",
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
      const cut = Object.values(view.charts)
        .flatMap((chart) => chart.elements)
        .filter((item) => item.role === "label" && item.value.endsWith("…"));
      return cut.length === 8 ? [] : [`${cut.length} long labels were cut, expected 8`];
    },
  },
  {
    id: "distorted-undrawable-labels",
    group: "distorted",
    kind: "renders",
    description:
      "Names with CJK, emoji, a tab, and a line break. The chart font cannot draw CJK or emoji, so each such character prints as ? and the row stays on one line.",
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
      const teams = barLabels(view, "spend_by_team", "Cost by team").join(",");
      return teams === "?????,Zürich" ? [] : [`teams printed as ${teams}`];
    },
  },
  {
    id: "distorted-many-rows",
    group: "distorted",
    kind: "renders",
    description:
      "Ninety teams, sixty features, thirty bugfixes, ninety tools, and forty-five tickets. Each chart keeps its largest rows and sums the rest.",
    ...manyRows(),
    empty: [],
    facts: (view) => {
      const last = barLabels(view, "spend_by_team", "Cost by team").at(-1);
      return last === "80 others" ? [] : [`the last team row is ${last}`];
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
      const [successful, failed] = barRows(view, "failures_and_tickets", OUTCOMES);
      const findings = successful?.barWidth === 0 ? [] : ["the success bar was drawn"];
      if (failed?.share !== "100.0%") {
        findings.push("the failure share is not 100.0%");
      }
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
    empty: [FAILED_TURNS, TICKETS, "Cost by tool"],
    facts: (view) => {
      const total = view.charts.spend_by_model.total;
      const findings = total === "$3.00" ? [] : [`the turn spend is ${total}`];
      if (!view.charts.spend_by_model.summary.includes("$325.50 in total")) {
        findings.push("the reply does not give the session spend");
      }
      return findings;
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
    empty: [TOP_BUGFIXES, FAILED_TURNS, TICKETS],
    facts: (view) => {
      const costs = barRows(view, "spend_by_team", "Cost by team")
        .map((row) => `${row.label}=${row.amount}`)
        .join(",");
      return costs === "d=$0.33,b=$0.01,c=$0.01,a=$0.00" ? [] : [`team costs are ${costs}`];
    },
  },
  {
    id: "distorted-large-numbers",
    group: "distorted",
    kind: "renders",
    description: "Nine-figure costs and ten-figure token counts. Every number still fits its space.",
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
    empty: [TOP_BUGFIXES],
  },
  {
    id: "distorted-hostile-names",
    group: "distorted",
    kind: "renders",
    description:
      "Names that carry Slack mentions, XML, and braces. No message can notify a channel and every chart still parses.",
    turns: [
      turn(1, {
        ...feature("<!channel>"),
        team: "<!channel> & {ops}",
        cost_usd: "5.00",
        outcome: "failure",
        ticket_id: "</text><rect/>",
        ticket_status: "in_progress",
        tool_calls: [tool("<@U123>", "0.20")],
      }),
    ],
    sessions: [session(1, { cost_usd: "5.00" })],
    empty: [TOP_BUGFIXES],
    facts: (view) => {
      const messages = [
        view.highlights,
        ...Object.values(view.charts).map((chart) => chart.summary),
      ];
      return messages.some((message) => /[<>]/.test(message))
        ? ["a Slack message carries raw markup from a row"]
        : [];
    },
  },
];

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
