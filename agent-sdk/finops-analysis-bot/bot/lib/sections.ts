import type { ChartPanel, IBarRow, IChart } from "./chart-svg.js";
import { shortUtcDate } from "./dates.js";
import type { IDailyReport, IMoneyRow } from "./metrics.js";
import { countOf, formatCount, formatShare, formatUsd } from "./money.js";
import { slackText } from "./slack-text.js";
import { businessLabel, SECTIONS, type SectionId } from "./theme.js";

export interface IReportSection {
  id: SectionId;
  title: string;
  /** Posted with the chart as the threaded reply. */
  summary: string;
  /** The same facts for a reader who cannot see the chart. */
  altText: string;
  chart: IChart;
}

interface ISectionContent {
  lines: string[];
  totalLabel: string;
  totalCents: number;
  panels: ChartPanel[];
}

interface ILeaderInput {
  rows: readonly IMoneyRow[];
  noun: string;
  totalCents: number;
  totalName: string;
}

const SINGLE_PANEL_ROWS = 10;
const SHARED_PANEL_ROWS = 5;
const NO_TURNS = "No turns ran on this day.";

export function buildSections(report: IDailyReport): IReportSection[] {
  const source = report.source === "sample" ? " · Sample data" : "";
  const subtitle = `${report.reportDate} UTC · ${businessLabel(report.businessId)}${source}`;
  return SECTIONS.map(({ id, title }) => {
    const { lines, totalLabel, totalCents, panels } = contentFor(id, report);
    return {
      id,
      title,
      summary: [`*${title}*`, ...lines.map(slackText)].join("\n"),
      altText: `${title} chart, ${report.reportDate}. ${lines.join(" ")}`,
      chart: { title, subtitle, totalLabel, totalCents, panels },
    };
  });
}

function contentFor(id: SectionId, report: IDailyReport): ISectionContent {
  switch (id) {
    case "spend_by_team":
      return teamSection(report);
    case "spend_by_model":
      return modelSection(report);
    case "spend_by_work_type":
      return workTypeSection(report);
    case "failures_and_tickets":
      return failureSection(report);
    case "daily_trend":
      return trendSection(report);
    case "tool_calls":
      return toolSection(report);
    default: {
      const unhandled: never = id;
      throw new Error(`Unhandled section: ${String(unhandled)}`);
    }
  }
}

function teamSection(report: IDailyReport): ISectionContent {
  return {
    lines: [
      leaderLine({
        rows: report.byTeam,
        noun: "team",
        totalCents: report.turnSpendCents,
        totalName: "turn spend",
      }) ?? NO_TURNS,
    ],
    totalLabel: "Turn spend",
    totalCents: report.turnSpendCents,
    panels: [barsPanel("Cost by team", report.byTeam, SINGLE_PANEL_ROWS)],
  };
}

function modelSection(report: IDailyReport): ISectionContent {
  const lines = [
    leaderLine({
      rows: report.byModel,
      noun: "model",
      totalCents: report.turnSpendCents,
      totalName: "turn spend",
    }) ?? NO_TURNS,
  ];
  if (report.highestTurn) {
    const { id, cents } = report.highestTurn;
    const turns = countOf(report.turnCount, "turn");
    const inputTokens = report.byModel.reduce((sum, row) => sum + row.inputTokens, 0);
    const outputTokens = report.byModel.reduce((sum, row) => sum + row.outputTokens, 0);
    lines.push(
      `${turns} averaged ${report.avgTurn}. The highest was ${id}, ${formatUsd(cents)}.`,
      `Tokens: ${formatCount(inputTokens)} in, ${formatCount(outputTokens)} out.`,
    );
  }
  if (report.highestSession) {
    const { id, cents } = report.highestSession;
    const sessions = countOf(report.sessionCount, "session");
    lines.push(
      `${sessions} averaged ${report.avgSession}, ${formatUsd(report.sessionSpendCents)} in total. ` +
        `The highest was ${id}, ${formatUsd(cents)}.`,
    );
  }
  return {
    lines,
    totalLabel: "Turn spend",
    totalCents: report.turnSpendCents,
    panels: [barsPanel("Cost by model", report.byModel, SINGLE_PANEL_ROWS)],
  };
}

function workTypeSection(report: IDailyReport): ISectionContent {
  const lines = [
    leaderLine({
      rows: report.byCategory,
      noun: "category",
      totalCents: report.turnSpendCents,
      totalName: "turn spend",
    }) ?? NO_TURNS,
  ];
  const topKeys = [
    topKey("feature", report.byFeature[0]),
    topKey("bugfix", report.byBugfix[0]),
  ].filter((line) => line !== "");
  if (topKeys.length > 0) {
    lines.push(topKeys.join(" "));
  }
  return {
    lines,
    totalLabel: "Turn spend",
    totalCents: report.turnSpendCents,
    panels: [
      barsPanel("Cost by category", report.byCategory, SHARED_PANEL_ROWS),
      barsPanel("Top features", report.byFeature, SHARED_PANEL_ROWS),
      barsPanel("Top bugfixes", report.byBugfix, SHARED_PANEL_ROWS),
    ],
  };
}

function failureSection(report: IDailyReport): ISectionContent {
  const failedTurns = countOf(report.failureTurnCount, "failed turn");
  const tickets = countOf(report.ticketFailureCount, "ticket");
  const failedSessions = countOf(report.failureSessionCount, "failed session");
  return {
    lines: [
      `${failedTurns}: ${formatUsd(report.failureSpendCents)}, ${report.failureShare} of turn spend.`,
      `${tickets} went from in progress to failure: ${formatUsd(report.ticketFailureSpendCents)}.`,
      `${failedSessions}: ${formatUsd(report.failureSessionSpendCents)}, not added to turn spend.`,
    ],
    totalLabel: "Failed turn spend",
    totalCents: report.failureSpendCents,
    panels: [
      {
        kind: "bars",
        heading: "Turn spend by outcome",
        rows: outcomeRows(report),
        emptyText: NO_TURNS,
      },
      {
        kind: "bars",
        heading: "Costliest failed turns",
        rows: topRows(
          report.failureTurns.map((turn) => ({ key: `${turn.id} (${turn.team})`, cents: turn.cents })),
          { limit: SHARED_PANEL_ROWS, tone: "danger" },
        ),
        emptyText: "No turn failed.",
      },
      {
        kind: "bars",
        heading: "Top tickets, in progress to failure",
        rows: topRows(
          report.tickets.map((ticket) => ({
            key: `${ticket.id} (${countOf(ticket.turns, "turn")})`,
            cents: ticket.cents,
          })),
          { limit: SHARED_PANEL_ROWS, tone: "danger" },
        ),
        emptyText: "No ticket went from in progress to failure.",
      },
    ],
  };
}

function outcomeRows(report: IDailyReport): IBarRow[] {
  if (report.turnCount === 0) {
    return [];
  }
  return [
    {
      label: "Successful",
      cents: report.successSpendCents,
      share: formatShare(report.successSpendCents, report.turnSpendCents),
      tone: "accent",
    },
    {
      label: "Failed",
      cents: report.failureSpendCents,
      share: report.failureShare,
      tone: "danger",
    },
  ];
}

function trendSection(report: IDailyReport): ISectionContent {
  const earlier = report.trend.slice(0, -1);
  const earlierCents = earlier.reduce((sum, day) => sum + day.cents, 0);
  const average = formatUsd(Math.round(earlierCents / Math.max(1, earlier.length)));
  return {
    lines: [
      `${formatUsd(report.turnSpendCents)} on ${report.reportDate}. ` +
        `The ${earlier.length} days before averaged ${average} a day.`,
    ],
    totalLabel: `Turn spend, ${report.trend.length} days`,
    totalCents: earlierCents + report.turnSpendCents,
    panels: [
      {
        kind: "columns",
        heading: "Turn spend per UTC day",
        columns: report.trend.map((day) => ({
          label: shortUtcDate(day.day),
          cents: day.cents,
          failureCents: day.failureCents,
        })),
      },
    ],
  };
}

function toolSection(report: IDailyReport): ISectionContent {
  const totalCents = report.byTool.reduce((sum, row) => sum + row.cents, 0);
  const leader = leaderLine({
    rows: report.byTool,
    noun: "tool",
    totalCents,
    totalName: "tool-call cost",
  });
  return {
    lines:
      leader === undefined
        ? ["No tool calls were recorded on this day."]
        : [leader, "Tool-call cost is not added to turn spend."],
    totalLabel: "Tool-call cost",
    totalCents,
    panels: [barsPanel("Cost by tool", report.byTool, SINGLE_PANEL_ROWS)],
  };
}

function leaderLine(input: ILeaderInput): string | undefined {
  const leader = input.rows[0];
  if (!leader) {
    return undefined;
  }
  const share = formatShare(leader.cents, input.totalCents);
  return (
    `${leader.key} is the top ${input.noun}: ${formatUsd(leader.cents)}, ` +
    `${share} of ${formatUsd(input.totalCents)} ${input.totalName}.`
  );
}

function topKey(noun: string, row: IMoneyRow | undefined): string {
  return row ? `Top ${noun} ${row.key}, ${formatUsd(row.cents)}.` : "";
}

function barsPanel(heading: string, rows: readonly IMoneyRow[], limit: number): ChartPanel {
  const whole = rows.reduce((sum, row) => sum + row.cents, 0);
  return {
    kind: "bars",
    heading,
    rows: topRows(rows, { limit, tone: "accent" }).map((row) => ({
      ...row,
      share: formatShare(row.cents, whole),
    })),
    emptyText: "No spend recorded.",
  };
}

/** The first rows, then one row that sums the rest, so the bars still add up to the total. */
function topRows(
  rows: readonly { key: string; cents: number }[],
  options: { limit: number; tone: IBarRow["tone"] },
): IBarRow[] {
  const shown = rows.length <= options.limit + 1 ? rows : rows.slice(0, options.limit);
  const rest = rows.slice(shown.length);
  const bars: IBarRow[] = shown.map((row) => ({
    label: row.key,
    cents: row.cents,
    tone: options.tone,
  }));
  if (rest.length > 0) {
    bars.push({
      label: `${rest.length} others`,
      cents: rest.reduce((sum, row) => sum + row.cents, 0),
      tone: "neutral",
    });
  }
  return bars;
}
