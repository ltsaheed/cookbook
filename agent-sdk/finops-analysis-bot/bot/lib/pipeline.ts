import { loadConfig, type FinopsConfig } from "./config.js";
import { utcDayWindow } from "./dates.js";
import { canonicalJson, sha256 } from "./hash.js";
import { renderHighlights } from "./highlights.js";
import { formatUsd } from "./money.js";
import { computeReport, type DailyReport } from "./metrics.js";
import { renderPdf } from "./pdf.js";
import { bySessionId, byTurnId, parseSession, parseTurn, type SessionRow, type TurnRow } from "./rows.js";
import { runQueryScript } from "./run-script.js";

export type ReportArtifacts = {
  report: DailyReport;
  pdf: Buffer;
  pageCount: number;
  highlights: string;
  pdfSha256: string;
};

export type LoadSummary = {
  reportDate: string;
  businessId: string;
  source: FinopsConfig["source"];
  rowCount: number;
  totalCostUsd: string;
  contentSha256: string;
};

/**
 * One computed DailyReport feeds both the PDF and the Slack highlights.
 * A later page view should render this same object.
 */
export async function buildDailyArtifacts(
  reportDate: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ReportArtifacts> {
  const config = loadConfig(env);
  const turns = await loadTurns(reportDate, env);
  const sessions = await loadSessions(reportDate, env);
  const window = utcDayWindow(reportDate);
  const report = computeReport({
    reportDate,
    businessId: config.businessId,
    source: config.source,
    windowStart: window.start,
    windowEnd: window.end,
    turns: turns.rows,
    sessions: sessions.rows,
  });
  const rendered = await renderPdf(report);
  const highlights = renderHighlights(report);
  return {
    report,
    pdf: rendered.pdf,
    pageCount: rendered.pageCount,
    highlights,
    pdfSha256: sha256(rendered.pdf),
  };
}

export async function loadTurns(reportDate: string, env: NodeJS.ProcessEnv = process.env): Promise<LoadSummary & { rows: TurnRow[] }> {
  const payload = await runQueryScript("query-turns.ts", reportDate, env);
  const rows = payload.rows.map(parseTurn).sort(byTurnId);
  return summarize(payload.reportDate, payload.businessId, payload.source, rows, rows.reduce((sum, row) => sum + row.cents, 0));
}

export async function loadSessions(
  reportDate: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LoadSummary & { rows: SessionRow[] }> {
  const payload = await runQueryScript("query-sessions.ts", reportDate, env);
  const rows = payload.rows.map(parseSession).sort(bySessionId);
  return summarize(payload.reportDate, payload.businessId, payload.source, rows, rows.reduce((sum, row) => sum + row.cents, 0));
}

function summarize<T>(
  reportDate: string,
  businessId: string,
  source: FinopsConfig["source"],
  rows: T[],
  cents: number,
): LoadSummary & { rows: T[] } {
  return {
    reportDate,
    businessId,
    source,
    rowCount: rows.length,
    totalCostUsd: formatUsd(cents),
    contentSha256: sha256(canonicalJson(rows)),
    rows,
  };
}
