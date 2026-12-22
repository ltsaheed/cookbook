import type { SectionId } from "../../bot/lib/theme.js";
import type { IReportDay } from "./case-rows.js";
import {
  average,
  cents,
  count,
  countOf,
  share,
  usd,
  type IExpected,
  type ILine,
  type IRawDay,
} from "./oracle.js";

/** Written out here, not read from theme.ts, so a changed colour fails an eval. */
export const TONE = { accent: "#0B5CAD", danger: "#B42318", neutral: "#6B7280" } as const;
const BUSINESS_LABEL = "Grok Build";

export interface IExpectedBar {
  label: string;
  cents: number;
  share: string;
  color: string;
}

export interface IExpectedPanel {
  heading: string;
  emptyText: string;
  bars: IExpectedBar[];
}

export interface IExpectedColumn {
  label: string;
  cents: number;
  failureCents: number;
}

export interface IExpectedChart {
  id: SectionId;
  title: string;
  totalLabel: string;
  total: number;
  /** Lines of the reply under its bold title, before Slack escaping. */
  lines: string[];
  panels: IExpectedPanel[];
  columns: IExpectedColumn[];
}

interface IMoneyPanel {
  heading: string;
  lines: readonly ILine[];
  limit: number;
}

const NO_TURNS = "No turns ran on this day.";

/**
 * The design contract: which charts are posted, in which order, and what each
 * one says. It is written out here instead of read from sections.ts, so a
 * renamed panel or a dropped figure fails an eval.
 */
export function expectedCharts(
  expected: IExpected,
  day: IReportDay,
  history: readonly IRawDay[],
): IExpectedChart[] {
  const spend = { totalLabel: "Turn spend", total: expected.turnSpend, columns: [] };
  const toolSpend = sum(expected.tools);
  return [
    {
      ...spend,
      id: "spend_by_team",
      title: "Spend by team",
      lines: [leader("team", expected.teams, "turn spend") ?? NO_TURNS],
      panels: [moneyPanel({ heading: "Cost by team", lines: expected.teams, limit: 10 })],
    },
    {
      ...spend,
      id: "spend_by_model",
      title: "Spend by model",
      lines: modelLines(expected),
      panels: [moneyPanel({ heading: "Cost by model", lines: expected.models, limit: 10 })],
    },
    {
      ...spend,
      id: "spend_by_work_type",
      title: "Spend by work type",
      lines: workLines(expected),
      panels: [
        moneyPanel({ heading: "Cost by category", lines: expected.categories, limit: 5 }),
        moneyPanel({ heading: "Top features", lines: expected.features, limit: 5 }),
        moneyPanel({ heading: "Top bugfixes", lines: expected.bugfixes, limit: 5 }),
      ],
    },
    failureChart(expected),
    trendChart(expected, day, history),
    {
      id: "tool_calls",
      title: "Tool call breakdown",
      totalLabel: "Tool-call cost",
      total: toolSpend,
      lines:
        expected.tools.length === 0
          ? ["No tool calls were recorded on this day."]
          : [
              leader("tool", expected.tools, "tool-call cost") ?? "",
              "Tool-call cost is not added to turn spend.",
            ],
      panels: [moneyPanel({ heading: "Cost by tool", lines: expected.tools, limit: 10 })],
      columns: [],
    },
  ];
}

export function expectedSubtitle(day: IReportDay): string {
  return `${day.date} UTC · ${BUSINESS_LABEL} · Sample data`;
}

export function expectedHighlights(expected: IExpected, day: IReportDay): string {
  const team = expected.teams[0];
  const teamCents = team?.cents ?? 0;
  return [
    `*FinOps Report - ${day.date}* (${BUSINESS_LABEL}, UTC day)`,
    `Total spend: ${usd(expected.turnSpend)} across ${expected.turnCount} turns and ${expected.sessionCount} sessions`,
    `Failed spend: ${usd(expected.failureSpend)} (${share(expected.failureSpend, expected.turnSpend)} of total)`,
    `Top team: ${slack(team?.key ?? "none")} ${usd(teamCents)} (${share(teamCents, expected.turnSpend)} of total)`,
    `Top anomaly: ${anomaly(expected)}`,
    "Charts are in this thread.",
  ].join("\n");
}

/** What Slack must receive for a value from a row, so that it cannot ping anyone. */
export function slack(value: string): string {
  return value
    .split(/\s+/)
    .join(" ")
    .trim()
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function anomaly(expected: IExpected): string {
  const ticket = expected.tickets[0];
  const failure = expected.failures[0];
  if (ticket) {
    const turns = countOf(ticket.count, "turn");
    return `ticket ${slack(ticket.key)} went from in progress to failure, ${usd(ticket.cents)} over ${turns}`;
  }
  return failure ? `failed turn ${slack(failure.key)}, ${usd(failure.cents)}` : "none";
}

function modelLines(expected: IExpected): string[] {
  const { highestTurn, highestSession } = expected;
  const lines = [leader("model", expected.models, "turn spend") ?? NO_TURNS];
  if (highestTurn) {
    lines.push(
      `${countOf(expected.turnCount, "turn")} averaged ${average(expected.turnSpend, expected.turnCount)}. ` +
        `The highest was ${highestTurn.key}, ${usd(highestTurn.cents)}.`,
      `Tokens: ${count(expected.inputTokens)} in, ${count(expected.outputTokens)} out.`,
    );
  }
  if (highestSession) {
    lines.push(
      `${countOf(expected.sessionCount, "session")} averaged ` +
        `${average(expected.sessionSpend, expected.sessionCount)}, ${usd(expected.sessionSpend)} in total. ` +
        `The highest was ${highestSession.key}, ${usd(highestSession.cents)}.`,
    );
  }
  return lines;
}

function workLines(expected: IExpected): string[] {
  const feature = expected.features[0];
  const bugfix = expected.bugfixes[0];
  const tops = [
    feature ? `Top feature ${feature.key}, ${usd(feature.cents)}.` : "",
    bugfix ? `Top bugfix ${bugfix.key}, ${usd(bugfix.cents)}.` : "",
  ];
  return [
    leader("category", expected.categories, "turn spend") ?? NO_TURNS,
    tops.filter(Boolean).join(" "),
  ].filter(Boolean);
}

function failureChart(expected: IExpected): IExpectedChart {
  const { turnSpend, failureSpend } = expected;
  const failureShare = share(failureSpend, turnSpend);
  const outcomes: IExpectedBar[] = [
    {
      label: "Successful",
      cents: turnSpend - failureSpend,
      share: share(turnSpend - failureSpend, turnSpend),
      color: TONE.accent,
    },
    { label: "Failed", cents: failureSpend, share: failureShare, color: TONE.danger },
  ];
  const failedTurns = expected.failures.map((row) => ({ ...row, key: `${row.key} (${row.team})` }));
  const tickets = expected.tickets.map((row) => ({
    ...row,
    key: `${row.key} (${countOf(row.count, "turn")})`,
  }));
  return {
    id: "failures_and_tickets",
    title: "Failures and top tickets",
    totalLabel: "Failed turn spend",
    total: failureSpend,
    lines: [
      `${countOf(expected.failures.length, "failed turn")}: ${usd(failureSpend)}, ${failureShare} of turn spend.`,
      `${countOf(tickets.length, "ticket")} went from in progress to failure: ${usd(expected.ticketSpend)}.`,
      `${countOf(expected.failureSessionCount, "failed session")}: ` +
        `${usd(expected.failureSessionSpend)}, not added to turn spend.`,
    ],
    panels: [
      {
        heading: "Turn spend by outcome",
        emptyText: NO_TURNS,
        bars: expected.turnCount === 0 ? [] : outcomes,
      },
      dangerPanel("Costliest failed turns", failedTurns, "No turn failed."),
      dangerPanel(
        "Top tickets, in progress to failure",
        tickets,
        "No ticket went from in progress to failure.",
      ),
    ],
    columns: [],
  };
}

function trendChart(
  expected: IExpected,
  day: IReportDay,
  history: readonly IRawDay[],
): IExpectedChart {
  const earlier = day.trend.slice(0, -1).map((entry) => {
    const row = history.find((item) => item.day === entry.day);
    return {
      label: entry.label,
      cents: cents(row?.cost_usd ?? "0"),
      failureCents: cents(row?.failure_cost_usd ?? "0"),
    };
  });
  const earlierSpend = sum(earlier);
  const today = {
    label: day.trend.at(-1)?.label ?? "",
    cents: expected.turnSpend,
    failureCents: expected.failureSpend,
  };
  return {
    id: "daily_trend",
    title: "Daily trend",
    totalLabel: "Turn spend, 7 days",
    total: earlierSpend + expected.turnSpend,
    lines: [
      `${usd(expected.turnSpend)} on ${day.date}. ` +
        `The 6 days before averaged ${usd(Math.round(earlierSpend / 6))} a day.`,
    ],
    panels: [{ heading: "Turn spend per UTC day", emptyText: "", bars: [] }],
    columns: [...earlier, today],
  };
}

function leader(noun: string, lines: readonly ILine[], whole: string): string | undefined {
  const first = lines[0];
  if (!first) {
    return undefined;
  }
  const total = sum(lines);
  return (
    `${first.key} is the top ${noun}: ${usd(first.cents)}, ` +
    `${share(first.cents, total)} of ${usd(total)} ${whole}.`
  );
}

function moneyPanel({ heading, lines, limit }: IMoneyPanel): IExpectedPanel {
  const total = sum(lines);
  return {
    heading,
    emptyText: "No spend recorded.",
    bars: topBars(lines, limit, TONE.accent).map((bar) => ({
      ...bar,
      share: share(bar.cents, total),
    })),
  };
}

function dangerPanel(heading: string, lines: readonly ILine[], emptyText: string): IExpectedPanel {
  return { heading, emptyText, bars: topBars(lines, 5, TONE.danger) };
}

/** One row past the limit is shown. From two on, they become one "others" row. */
function topBars(lines: readonly ILine[], limit: number, color: string): IExpectedBar[] {
  const kept = lines.length > limit + 1 ? lines.slice(0, limit) : lines;
  const rest = lines.slice(kept.length);
  const bars = kept.map((line) => ({ label: line.key, cents: line.cents, share: "", color }));
  const others = { label: `${rest.length} others`, cents: sum(rest), share: "", color: TONE.neutral };
  return rest.length > 0 ? [...bars, others] : bars;
}

function sum(lines: readonly { cents: number }[]): number {
  return lines.reduce((total, line) => total + line.cents, 0);
}
