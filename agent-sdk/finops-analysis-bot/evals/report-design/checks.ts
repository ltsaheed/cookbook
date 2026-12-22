import { computeReport, type IDailyReport } from "../../bot/lib/metrics.js";
import { renderReport, type IRenderedReport } from "../../bot/lib/pipeline.js";
import {
  bySessionId,
  byTurnId,
  parseDailySpend,
  parseSession,
  parseTurn,
} from "../../bot/lib/rows.js";
import {
  BUSINESS_ID,
  DEFAULT_DAY,
  type CaseGroup,
  type DesignCase,
  type IRejectCase,
  type IRenderCase,
} from "./case-rows.js";
import {
  chartsOf,
  readReport,
  type IChartView,
  type IPanelView,
  type IReportView,
} from "./chart-reader.js";
import { checkGeometry, checkImages } from "./drawing-checks.js";
import {
  expectedCharts,
  expectedHighlights,
  expectedSubtitle,
  slack,
  type IExpectedChart,
  type IExpectedColumn,
  type IExpectedPanel,
} from "./expected-charts.js";
import { expectedFor, usd } from "./oracle.js";

export interface IAreaResult {
  /** A section id, or a check that spans the report. */
  area: string;
  /** One line per thing that is wrong. Empty means the area passed. */
  findings: string[];
}

export interface ICaseResult {
  id: string;
  group: CaseGroup;
  areas: IAreaResult[];
  metrics: Record<string, number>;
}

/** Breaks a report on purpose, to prove a check notices. Used by tests only. */
export interface ITamper {
  report?: (report: IDailyReport) => IDailyReport;
  rendered?: (rendered: IRenderedReport) => IRenderedReport;
}

/** The largest amount fills this length. Every other mark is in proportion. */
const TRACK_WIDTH = 410;
const COLUMN_HEIGHT = 300;
const MIN_MARK_PX = 4;
const UNDRAWABLE = /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\x20-\x7E·…–—‘’“”]/gu;

/**
 * Runs one case through the same parse, compute, and render steps as the
 * pipeline, then grades the result one area at a time.
 */
export function runCase(designCase: DesignCase, tamper: ITamper = {}): ICaseResult {
  const { id, group } = designCase;
  if (designCase.kind === "rejects") {
    const findings = checkRejects(designCase);
    return { id, group, areas: [{ area: "rejects", findings }], metrics: {} };
  }
  const day = designCase.day ?? DEFAULT_DAY;
  const built = buildReport(designCase);
  const report = tamper.report ? tamper.report(built) : built;
  const rendered = renderReport(report);
  const first = tamper.rendered ? tamper.rendered(rendered) : rendered;
  const second = renderReport(report);
  const view = readReport(first);
  const expected = expectedFor(designCase.turns, designCase.sessions);
  const charts = expectedCharts(expected, day, designCase.history ?? []);
  const message = expectedHighlights(expected, day);
  return {
    id,
    group,
    areas: [
      { area: "structure", findings: checkStructure(first, charts) },
      {
        area: "parent_message",
        findings: differs("the parent message", view.highlights, message),
      },
      ...charts.map((chart) => ({
        area: chart.id,
        findings: checkChart(view.charts[chart.id], chart, expectedSubtitle(day)),
      })),
      { area: "geometry", findings: checkGeometry(view) },
      { area: "images", findings: checkImages(first, second, view) },
      { area: "scenario", findings: checkScenario(designCase, view) },
    ],
    metrics: {
      charts: first.sections.length,
      bars: chartsOf(view)
        .flatMap((chart) => chart.elements)
        .filter((item) => item.role === "bar").length,
      png_bytes: first.sections.reduce((total, section) => total + section.png.length, 0),
    },
  };
}

export function failedAreas(result: ICaseResult): IAreaResult[] {
  return result.areas.filter((area) => area.findings.length > 0);
}

/** True when `printed` is `full`, or `full` cut short and ended with "…". */
export function sameLabel(printed: string, full: string): boolean {
  const drawable = full.replace(/\s+/g, " ").replace(UNDRAWABLE, "?").trim();
  if (printed === drawable) {
    return true;
  }
  const kept = printed.slice(0, -1);
  return printed.endsWith("…") && kept.length < drawable.length && drawable.startsWith(kept);
}

function checkRejects(designCase: IRejectCase): string[] {
  try {
    buildReport(designCase);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return designCase.error.test(message)
      ? []
      : [`refused with "${message}", expected ${String(designCase.error)}`];
  }
  return ["invalid rows were accepted and would have been charted"];
}

function buildReport(designCase: DesignCase): IDailyReport {
  const isRendered = designCase.kind === "renders";
  const day = isRendered ? (designCase.day ?? DEFAULT_DAY) : DEFAULT_DAY;
  const history = isRendered ? (designCase.history ?? []) : [];
  return computeReport({
    reportDate: day.date,
    businessId: BUSINESS_ID,
    source: "sample",
    turns: designCase.turns.map(parseTurn).sort(byTurnId),
    sessions: designCase.sessions.map(parseSession).sort(bySessionId),
    history: history.map(parseDailySpend),
  });
}

function checkStructure(
  rendered: IRenderedReport,
  charts: readonly IExpectedChart[],
): string[] {
  const files = rendered.sections.map((section) => section.fileName).join(", ");
  const wanted = charts
    .map((chart, index) => `0${index + 1}-${chart.id.replaceAll("_", "-")}.png`)
    .join(", ");
  return differs("the reply order", files, wanted);
}

function checkChart(chart: IChartView, expected: IExpectedChart, subtitle: string): string[] {
  const { title, lines } = expected;
  const summary = [`*${title}*`, ...lines.map(slack)].join("\n");
  const date = subtitle.slice(0, 10);
  const headings = chart.panels.map((panel) => panel.heading).join(", ");
  const findings = [
    ...differs("the title", chart.title, title),
    ...differs("the subtitle", chart.subtitle, subtitle),
    ...differs("the total label", chart.totalLabel, expected.totalLabel),
    ...differs("the total", chart.total, usd(expected.total)),
    ...differs("the reply text", chart.summary, summary),
    ...differs("the alt text", chart.altText, `${title} chart, ${date}. ${lines.join(" ")}`),
    ...differs("the panels", headings, expected.panels.map((panel) => panel.heading).join(", ")),
  ];
  for (const panel of expected.panels) {
    const drawn = chart.panels.find((item) => item.heading === panel.heading);
    if (drawn) {
      findings.push(...checkPanel(drawn, panel), ...checkColumns(drawn, expected.columns));
    }
  }
  return findings;
}

function checkPanel(panel: IPanelView, expected: IExpectedPanel): string[] {
  const max = Math.max(0, ...expected.bars.map((bar) => bar.cents));
  const findings = [
    ...differs(`${panel.heading}: the empty text`, panel.emptyText, expected.bars.length === 0 ? expected.emptyText : ""),
    ...differs(`${panel.heading}: the row count`, panel.rows.length, expected.bars.length),
  ];
  expected.bars.forEach((bar, index) => {
    const row = panel.rows[index];
    if (!row) {
      return;
    }
    const at = `${panel.heading} row ${index + 1}`;
    if (!sameLabel(row.label, bar.label)) {
      findings.push(`${at}: the label is "${row.label}", expected "${bar.label}"`);
    }
    findings.push(
      ...differs(`${at}: the amount`, row.amount, usd(bar.cents)),
      ...differs(`${at}: the share`, row.share, bar.share),
      ...differs(`${at}: the track width`, row.trackWidth, TRACK_WIDTH),
      ...differs(`${at}: the bar width`, row.barWidth, markLength(bar.cents, max, TRACK_WIDTH)),
      ...differs(`${at}: the bar colour`, row.color, bar.cents > 0 ? bar.color : ""),
    );
  });
  return findings;
}

function checkColumns(panel: IPanelView, columns: readonly IExpectedColumn[]): string[] {
  const max = Math.max(0, ...columns.map((column) => column.cents));
  const findings = differs("the column count", panel.columns.length, columns.length);
  columns.forEach((column, index) => {
    const drawn = panel.columns[index];
    if (!drawn) {
      return;
    }
    const success = markLength(column.cents - column.failureCents, max, COLUMN_HEIGHT);
    const failure = markLength(column.failureCents, max, COLUMN_HEIGHT);
    findings.push(
      ...differs(`day ${index + 1}: the label`, drawn.label, column.label),
      ...differs(`${column.label}: the amount`, drawn.amount, usd(column.cents)),
      ...differs(`${column.label}: the success height`, drawn.successHeight, success),
      ...differs(`${column.label}: the failure height`, drawn.failureHeight, failure),
    );
  });
  return findings;
}

function markLength(amount: number, max: number, full: number): number {
  if (amount === 0) {
    return 0;
  }
  return Math.max(MIN_MARK_PX, Math.round((amount / max) * full * 100) / 100);
}

function checkScenario(designCase: IRenderCase, view: IReportView): string[] {
  const empty = chartsOf(view)
    .flatMap((chart) => chart.panels)
    .filter((panel) => panel.emptyText !== "")
    .map((panel) => panel.heading);
  return [
    ...differs("the empty panels", empty.join("; "), designCase.empty.join("; ")),
    ...(designCase.facts?.(view) ?? []),
  ];
}

function differs(name: string, actual: string | number, expected: string | number): string[] {
  return actual === expected
    ? []
    : [`${name} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`];
}
