import { renderChartPng } from "./chart-png.js";
import { renderChartSvg } from "./chart-svg.js";
import { loadConfig, type FinopsConfig } from "./config.js";
import { canonicalJson, sha256 } from "./hash.js";
import { renderHighlights } from "./highlights.js";
import { computeReport, type IDailyReport } from "./metrics.js";
import { formatUsd } from "./money.js";
import {
  bySessionId,
  byTurnId,
  parseDailySpend,
  parseSession,
  parseTurn,
  type IDailySpendRow,
  type SessionRow,
  type TurnRow,
} from "./rows.js";
import { runQueryScript } from "./run-script.js";
import { buildSections, type IReportSection } from "./sections.js";

export interface IRenderedSection extends Omit<IReportSection, "chart"> {
  /** Such as `01-spend-by-team.png`. */
  fileName: string;
  svg: string;
  png: Buffer;
}

export interface IRenderedReport {
  /** The parent Slack message. */
  highlights: string;
  sections: IRenderedSection[];
  /**
   * Hash of every posted text and every chart's SVG. PNG bytes are left out,
   * because they can differ between CPU types for the same chart.
   */
  reportSha256: string;
}

export interface IReportArtifacts extends IRenderedReport {
  report: IDailyReport;
}

export type LoadSummary = {
  reportDate: string;
  businessId: string;
  source: FinopsConfig["source"];
  rowCount: number;
  totalCostUsd: string;
  contentSha256: string;
};

/** One computed report feeds the parent message, every reply, and every chart. */
export async function buildDailyArtifacts(
  reportDate: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<IReportArtifacts> {
  const config = loadConfig(env);
  const turns = await loadTurns(reportDate, env);
  const sessions = await loadSessions(reportDate, env);
  const history = await loadHistory(reportDate, env);
  const report = computeReport({
    reportDate,
    businessId: config.businessId,
    source: config.source,
    turns: turns.rows,
    sessions: sessions.rows,
    history,
  });
  return { report, ...renderReport(report) };
}

export function renderReport(report: IDailyReport): IRenderedReport {
  const highlights = renderHighlights(report);
  const sections = buildSections(report).map(({ chart, ...section }, index) => {
    const svg = renderChartSvg(chart);
    const number = String(index + 1).padStart(2, "0");
    return {
      ...section,
      fileName: `${number}-${section.id.replaceAll("_", "-")}.png`,
      svg,
      png: renderChartPng(svg),
    };
  });
  const posted = sections.map(({ title, summary, altText, svg }) => ({ title, summary, altText, svg }));
  return {
    highlights,
    sections,
    reportSha256: sha256(canonicalJson({ highlights, sections: posted })),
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

async function loadHistory(reportDate: string, env: NodeJS.ProcessEnv): Promise<IDailySpendRow[]> {
  const payload = await runQueryScript("query-daily-spend.ts", reportDate, env);
  return payload.rows.map(parseDailySpend);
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
