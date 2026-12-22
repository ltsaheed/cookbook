import { SECTIONS, type SectionId } from "../../bot/lib/theme.js";
import type { IRenderedReport } from "../../bot/lib/pipeline.js";

/** One `<text>` or `<rect>` of a chart, with its attributes read back from the SVG. */
export interface IElement {
  kind: "text" | "rect";
  role: string;
  /** Heading of the panel it is in. Empty for the chart header. */
  panel: string;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  value: string;
  sizePx: number;
  weight: number;
  anchor: string;
}

export interface IBarView {
  label: string;
  amount: string;
  /** Empty when the row prints no share. */
  share: string;
  trackWidth: number;
  barWidth: number;
  color: string;
}

export interface IColumnView {
  label: string;
  amount: string;
  successHeight: number;
  failureHeight: number;
}

export interface IPanelView {
  heading: string;
  emptyText: string;
  rows: IBarView[];
  columns: IColumnView[];
}

export interface IChartView {
  id: SectionId;
  title: string;
  subtitle: string;
  total: string;
  totalLabel: string;
  summary: string;
  altText: string;
  width: number;
  height: number;
  elements: IElement[];
  panels: IPanelView[];
}

/** The report as a reader of the Slack thread gets it. */
export interface IReportView {
  highlights: string;
  charts: Record<SectionId, IChartView>;
}

const ELEMENT = /<(?:g data-panel="([^"]*)"|(text|rect) (data-role="[^>]*?)\/?)>(?:([^<]*)<\/text>)?|<\/g>/g;

export function readReport(rendered: IRenderedReport): IReportView {
  const chart = (id: SectionId): IChartView => {
    const section = rendered.sections.find((item) => item.id === id);
    if (!section) {
      throw new Error(`The report has no ${id} section.`);
    }
    return { ...readChart(section.svg), id, summary: section.summary, altText: section.altText };
  };
  return {
    highlights: rendered.highlights,
    charts: {
      spend_by_team: chart("spend_by_team"),
      spend_by_model: chart("spend_by_model"),
      spend_by_work_type: chart("spend_by_work_type"),
      failures_and_tickets: chart("failures_and_tickets"),
      daily_trend: chart("daily_trend"),
      tool_calls: chart("tool_calls"),
    },
  };
}

export function chartsOf(view: IReportView): IChartView[] {
  return SECTIONS.map(({ id }) => view.charts[id]);
}

export function barRows(view: IReportView, section: SectionId, heading: string): IBarView[] {
  return view.charts[section].panels.find((panel) => panel.heading === heading)?.rows ?? [];
}

export function barLabels(view: IReportView, section: SectionId, heading: string): string[] {
  return barRows(view, section, heading).map((row) => row.label);
}

function readChart(svg: string): Omit<IChartView, "id" | "summary" | "altText"> {
  const elements = readElements(svg);
  const header = (role: string): string =>
    elements.find((item) => item.panel === "" && item.role === role)?.value ?? "";
  const headings = [...new Set(elements.map((item) => item.panel))].filter((name) => name !== "");
  const size = /<svg [^>]*width="(\d+)" height="(\d+)"/.exec(svg);
  return {
    title: header("title"),
    subtitle: header("subtitle"),
    total: header("total"),
    totalLabel: header("total_label"),
    width: Number(size?.[1]),
    height: Number(size?.[2]),
    elements,
    panels: headings.map((name) => readPanel(elements.filter((item) => item.panel === name))),
  };
}

function readElements(svg: string): IElement[] {
  const elements: IElement[] = [];
  let panel = "";
  for (const match of svg.matchAll(ELEMENT)) {
    if (match[0].startsWith("</g") || match[1] !== undefined) {
      panel = unescapeXml(match[1] ?? "");
      continue;
    }
    const attribute = (name: string): string =>
      new RegExp(`(?:^| )${name}="([^"]*)"`).exec(match[3] ?? "")?.[1] ?? "";
    elements.push({
      kind: match[2] === "text" ? "text" : "rect",
      role: attribute("data-role"),
      panel,
      row: attribute("data-row") === "" ? -1 : Number(attribute("data-row")),
      x: Number(attribute("x")),
      y: Number(attribute("y")),
      width: Number(attribute("width")),
      height: Number(attribute("height")),
      color: attribute("fill"),
      value: unescapeXml(match[4] ?? ""),
      sizePx: Number(attribute("font-size")),
      weight: Number(attribute("font-weight")),
      anchor: attribute("text-anchor"),
    });
  }
  return elements;
}

function readPanel(elements: readonly IElement[]): IPanelView {
  const find = (role: string, row = -1): IElement | undefined =>
    elements.find((item) => item.role === role && item.row === row);
  const isColumns = elements.some((item) => item.role === "baseline");
  const rowNumbers = [...new Set(elements.map((item) => item.row))].filter((row) => row >= 0);
  return {
    heading: find("heading")?.value ?? "",
    emptyText: find("empty")?.value ?? "",
    rows: isColumns
      ? []
      : rowNumbers.map((row) => ({
          label: find("label", row)?.value ?? "",
          amount: find("amount", row)?.value ?? "",
          share: find("share", row)?.value ?? "",
          trackWidth: find("track", row)?.width ?? 0,
          barWidth: find("bar", row)?.width ?? 0,
          color: find("bar", row)?.color ?? "",
        })),
    columns: isColumns
      ? rowNumbers.map((row) => ({
          label: find("label", row)?.value ?? "",
          amount: find("amount", row)?.value ?? "",
          successHeight: find("success", row)?.height ?? 0,
          failureHeight: find("failure", row)?.height ?? 0,
        }))
      : [],
  };
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}
