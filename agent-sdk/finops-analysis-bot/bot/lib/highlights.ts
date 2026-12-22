import fs from "node:fs";
import path from "node:path";

import type { IDailyReport } from "./metrics.js";
import { countOf, formatShare, formatUsd } from "./money.js";
import { projectRoot } from "./paths.js";
import { slackText } from "./slack-text.js";
import { businessLabel } from "./theme.js";

export const HIGHLIGHT_KEYS = [
  "report_date",
  "business_id",
  "turn_spend",
  "turn_count",
  "session_count",
  "failure_spend",
  "failure_share",
  "top_team",
  "top_team_cost",
  "top_team_share",
  "top_anomaly",
] as const;

export type HighlightKey = (typeof HIGHLIGHT_KEYS)[number];

const PLACEHOLDER = /\{([a-z0-9_]+)\}/g;

/** The parent Slack message. */
export function renderHighlights(
  report: IDailyReport,
  template: string = readHighlightsTemplate(),
): string {
  const values = highlightValues(report);
  if (/[{}]/.test(template.replace(PLACEHOLDER, ""))) {
    throw new Error("Highlights template has a brace that is not part of a placeholder.");
  }
  return template.trim().replace(PLACEHOLDER, (match, key: string) => {
    if (!isHighlightKey(key)) {
      throw new Error(`Unknown highlights placeholder ${match}`);
    }
    return values[key];
  });
}

function readHighlightsTemplate(): string {
  return fs.readFileSync(path.join(projectRoot(), "templates", "slack-highlights.txt"), "utf8");
}

function highlightValues(report: IDailyReport): Record<HighlightKey, string> {
  const topTeam = report.byTeam[0];
  const topTeamCents = topTeam?.cents ?? 0;
  return {
    report_date: report.reportDate,
    business_id: slackText(businessLabel(report.businessId)),
    turn_spend: formatUsd(report.turnSpendCents),
    turn_count: String(report.turnCount),
    session_count: String(report.sessionCount),
    failure_spend: formatUsd(report.failureSpendCents),
    failure_share: report.failureShare,
    top_team: slackText(topTeam?.key ?? "none"),
    top_team_cost: formatUsd(topTeamCents),
    top_team_share: formatShare(topTeamCents, report.turnSpendCents),
    top_anomaly: topAnomaly(report),
  };
}

/** The costliest in-progress to failure ticket, else the costliest failed turn. */
function topAnomaly(report: IDailyReport): string {
  const ticket = report.tickets[0];
  if (ticket) {
    const turns = countOf(ticket.turns, "turn");
    return `ticket ${slackText(ticket.id)} went from in progress to failure, ${formatUsd(ticket.cents)} over ${turns}`;
  }
  const turn = report.failureTurns[0];
  if (turn) {
    return `failed turn ${slackText(turn.id)}, ${formatUsd(turn.cents)}`;
  }
  return "none";
}

function isHighlightKey(value: string): value is HighlightKey {
  return HIGHLIGHT_KEYS.some((key) => key === value);
}
