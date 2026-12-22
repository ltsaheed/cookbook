import fs from "node:fs";
import path from "node:path";

import { formatUsd } from "./money.js";
import type { DailyReport } from "./metrics.js";
import { projectRoot } from "./paths.js";
import { businessLabel } from "./theme.js";

export const highlightKeys = [
  "report_date",
  "business_id",
  "turn_count",
  "session_count",
  "turn_spend",
  "avg_turn_cost",
  "avg_session_cost",
  "highest_turn_id",
  "highest_turn_cost",
  "highest_turn_model",
  "highest_session_id",
  "highest_session_cost",
  "failure_spend",
  "failure_share",
  "top_team",
  "top_team_cost",
  "ticket_failure_spend",
  "ticket_failure_count",
] as const;

export type HighlightKey = (typeof highlightKeys)[number];

export function highlightsTemplatePath(): string {
  return path.join(projectRoot(), "templates", "slack-highlights.txt");
}

export function readHighlightsTemplate(): string {
  return fs.readFileSync(highlightsTemplatePath(), "utf8");
}

export function highlightValues(report: DailyReport): Record<HighlightKey, string> {
  const topTeam = report.byTeam[0];
  return {
    report_date: report.reportDate,
    business_id: businessLabel(report.businessId),
    turn_count: String(report.turnCount),
    session_count: String(report.sessionCount),
    turn_spend: formatUsd(report.turnSpendCents),
    avg_turn_cost: report.avgTurn,
    avg_session_cost: report.avgSession,
    highest_turn_id: report.highestTurn?.id ?? "none",
    highest_turn_cost: formatUsd(report.highestTurn?.cents ?? 0),
    highest_turn_model: report.highestTurn?.model ?? "none",
    highest_session_id: report.highestSession?.id ?? "none",
    highest_session_cost: formatUsd(report.highestSession?.cents ?? 0),
    failure_spend: formatUsd(report.failureSpendCents),
    failure_share: report.failureShare,
    top_team: topTeam?.key ?? "none",
    top_team_cost: formatUsd(topTeam?.cents ?? 0),
    ticket_failure_spend: formatUsd(report.ticketFailureSpendCents),
    ticket_failure_count: String(report.ticketFailureCount),
  };
}

export function renderHighlights(report: DailyReport, template = readHighlightsTemplate()): string {
  const values = highlightValues(report);
  const filled = template.trim().replace(/\{([a-z0-9_]+)\}/g, (match, key: string) => {
    if (!Object.hasOwn(values, key)) {
      throw new Error(`Unknown highlights placeholder ${match}`);
    }
    return values[key as HighlightKey];
  });
  if (filled.includes("{") || filled.includes("}")) {
    throw new Error("Highlights template still has an unfilled placeholder.");
  }
  return filled;
}
