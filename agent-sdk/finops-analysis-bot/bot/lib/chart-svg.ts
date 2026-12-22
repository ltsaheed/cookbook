import { escapeXml, fitFigureSize, fitLabel, type FontWeight } from "./chart-text.js";
import { formatUsd } from "./money.js";
import { THEME } from "./theme.js";

export type BarTone = "accent" | "danger" | "neutral";

export interface IBarRow {
  label: string;
  cents: number;
  /** Printed after the amount. Left out when a share would mean nothing. */
  share?: string;
  tone: BarTone;
}

export interface IBarsPanel {
  kind: "bars";
  heading: string;
  rows: readonly IBarRow[];
  emptyText: string;
}

export interface IColumn {
  label: string;
  cents: number;
  failureCents: number;
}

export interface IColumnsPanel {
  kind: "columns";
  heading: string;
  columns: readonly IColumn[];
}

export type ChartPanel = IBarsPanel | IColumnsPanel;

export interface IChart {
  title: string;
  subtitle: string;
  totalLabel: string;
  totalCents: number;
  panels: readonly ChartPanel[];
}

interface IDrawnPanel {
  svg: string;
  height: number;
}

interface IText {
  role: string;
  value: string;
  x: number;
  y: number;
  sizePx: number;
  weight?: FontWeight;
  color?: string;
  anchor?: "start" | "middle" | "end";
  row?: number;
}

interface IRect {
  role: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  row?: number;
}

const LEFT = THEME.chart.margin;
const RIGHT = THEME.chart.width - THEME.chart.margin;
const HEADER_HEIGHT = 148;
const HEADER_TOTAL_WIDTH = 420;
const HEADING_HEIGHT = 48;
const PANEL_GAP = 28;
const BOTTOM_PADDING = 32;

const ROW_HEIGHT = 52;
const ROW_TEXT_PX = 26;
const BAR_HEIGHT = 28;
const LABEL_WIDTH = 340;
const TRACK_LEFT = LEFT + LABEL_WIDTH + 20;
const TRACK_WIDTH = 410;
const AMOUNT_RIGHT = 1040;
const AMOUNT_WIDTH = AMOUNT_RIGHT - TRACK_LEFT - TRACK_WIDTH - 16;
/** A small amount keeps a visible bar. A zero amount has none. */
const MIN_MARK_PX = 4;

const COLUMN_PLOT_HEIGHT = 300;
const COLUMN_LABEL_HEIGHT = 48;
const COLUMN_WIDTH_SHARE = 0.62;

/**
 * Draws one chart. The same input always gives the same string. The
 * `data-role` and `data-row` attributes let the evals read a chart back.
 */
export function renderChartSvg(chart: IChart): string {
  const parts: string[] = [drawHeader(chart)];
  let top = HEADER_HEIGHT;
  for (const panel of chart.panels) {
    const drawn = drawPanel(panel, top);
    parts.push(drawn.svg);
    top += drawn.height + PANEL_GAP;
  }
  const height = top - PANEL_GAP + BOTTOM_PADDING;
  const { width } = THEME.chart;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="${THEME.color.background}"/>`,
    ...parts,
    "</svg>",
    "",
  ].join("\n");
}

function drawHeader(chart: IChart): string {
  const total = formatUsd(chart.totalCents);
  const nameWidth = RIGHT - LEFT - HEADER_TOTAL_WIDTH - 20;
  const lines = [
    text({
      role: "title",
      value: fitLabel(chart.title, nameWidth, { sizePx: 40, weight: 700 }),
      x: LEFT,
      y: 70,
      sizePx: 40,
      weight: 700,
    }),
    text({
      role: "subtitle",
      value: fitLabel(chart.subtitle, nameWidth, { sizePx: 24, weight: 400 }),
      x: LEFT,
      y: 108,
      sizePx: 24,
      color: THEME.color.muted,
    }),
    text({
      role: "total",
      value: total,
      x: RIGHT,
      y: 70,
      sizePx: fitFigureSize(total, HEADER_TOTAL_WIDTH, { sizePx: 40, weight: 700 }),
      weight: 700,
      anchor: "end",
    }),
    text({
      role: "total_label",
      value: chart.totalLabel,
      x: RIGHT,
      y: 108,
      sizePx: 24,
      color: THEME.color.muted,
      anchor: "end",
    }),
    rect({
      role: "rule",
      x: LEFT,
      y: 128,
      width: RIGHT - LEFT,
      height: 2,
      color: THEME.color.rule,
    }),
  ];
  return lines.join("\n");
}

function drawPanel(panel: ChartPanel, top: number): IDrawnPanel {
  switch (panel.kind) {
    case "bars":
      return drawBars(panel, top);
    case "columns":
      return drawColumns(panel, top);
    default: {
      const unhandled: never = panel;
      throw new Error(`Unhandled chart panel: ${JSON.stringify(unhandled)}`);
    }
  }
}

function drawBars(panel: IBarsPanel, top: number): IDrawnPanel {
  const lines = [`<g data-panel="${escapeXml(panel.heading)}">`, heading(panel.heading, top)];
  const max = Math.max(0, ...panel.rows.map((row) => row.cents));
  panel.rows.forEach((row, index) => {
    lines.push(...drawBarRow(row, index, top + HEADING_HEIGHT + index * ROW_HEIGHT, max));
  });
  if (panel.rows.length === 0) {
    lines.push(
      text({
        role: "empty",
        value: panel.emptyText,
        x: LEFT,
        y: top + HEADING_HEIGHT + 35,
        sizePx: ROW_TEXT_PX,
        color: THEME.color.muted,
      }),
    );
  }
  lines.push("</g>");
  return {
    svg: lines.join("\n"),
    height: HEADING_HEIGHT + Math.max(1, panel.rows.length) * ROW_HEIGHT,
  };
}

function drawBarRow(row: IBarRow, index: number, top: number, max: number): string[] {
  const baseline = top + 35;
  const barTop = top + (ROW_HEIGHT - BAR_HEIGHT) / 2;
  const amount = formatUsd(row.cents);
  const bar = { y: barTop, height: BAR_HEIGHT, x: TRACK_LEFT, row: index };
  const lines = [
    text({
      role: "label",
      value: fitLabel(row.label, LABEL_WIDTH, { sizePx: ROW_TEXT_PX, weight: 400 }),
      x: LEFT,
      y: baseline,
      sizePx: ROW_TEXT_PX,
      row: index,
    }),
    rect({ ...bar, role: "track", width: TRACK_WIDTH, color: THEME.color.track }),
  ];
  const width = markLength(row.cents, max, TRACK_WIDTH);
  if (width > 0) {
    lines.push(rect({ ...bar, role: "bar", width, color: THEME.color[row.tone] }));
  }
  lines.push(
    text({
      role: "amount",
      value: amount,
      x: AMOUNT_RIGHT,
      y: baseline,
      sizePx: fitFigureSize(amount, AMOUNT_WIDTH, { sizePx: ROW_TEXT_PX, weight: 700 }),
      weight: 700,
      anchor: "end",
      row: index,
    }),
  );
  if (row.share !== undefined) {
    lines.push(
      text({
        role: "share",
        value: row.share,
        x: RIGHT,
        y: baseline,
        sizePx: ROW_TEXT_PX,
        color: THEME.color.muted,
        anchor: "end",
        row: index,
      }),
    );
  }
  return lines;
}

function drawColumns(panel: IColumnsPanel, top: number): IDrawnPanel {
  const lines = [
    `<g data-panel="${escapeXml(panel.heading)}">`,
    heading(panel.heading, top),
    ...drawLegend(top),
  ];
  const max = Math.max(0, ...panel.columns.map((column) => column.cents));
  const base = top + HEADING_HEIGHT + COLUMN_LABEL_HEIGHT + COLUMN_PLOT_HEIGHT;
  const slot = (RIGHT - LEFT) / panel.columns.length;
  const width = round(slot * COLUMN_WIDTH_SHARE);
  panel.columns.forEach((column, index) => {
    const x = round(LEFT + slot * index + (slot - width) / 2);
    const middle = round(x + width / 2);
    const amount = formatUsd(column.cents);
    const last = index === panel.columns.length - 1;
    const success = markLength(column.cents - column.failureCents, max, COLUMN_PLOT_HEIGHT);
    const failure = markLength(column.failureCents, max, COLUMN_PLOT_HEIGHT);
    const mark = { x, width, row: index };
    if (success > 0) {
      const y = round(base - success);
      lines.push(rect({ ...mark, role: "success", y, height: success, color: THEME.color.accent }));
    }
    if (failure > 0) {
      const y = round(base - success - failure);
      lines.push(rect({ ...mark, role: "failure", y, height: failure, color: THEME.color.danger }));
    }
    lines.push(
      text({
        role: "amount",
        value: amount,
        x: middle,
        y: round(base - success - failure - 14),
        sizePx: fitFigureSize(amount, slot - 10, { sizePx: 24, weight: 700 }),
        weight: 700,
        anchor: "middle",
        row: index,
      }),
      text({
        role: "label",
        value: column.label,
        x: middle,
        y: base + 36,
        sizePx: 24,
        weight: last ? 700 : 400,
        color: last ? THEME.color.ink : THEME.color.muted,
        anchor: "middle",
        row: index,
      }),
    );
  });
  lines.push(
    rect({
      role: "baseline",
      x: LEFT,
      y: base,
      width: RIGHT - LEFT,
      height: 2,
      color: THEME.color.neutral,
    }),
    "</g>",
  );
  return {
    svg: lines.join("\n"),
    height: HEADING_HEIGHT + 2 * COLUMN_LABEL_HEIGHT + COLUMN_PLOT_HEIGHT,
  };
}

function drawLegend(top: number): string[] {
  const y = top + 14;
  const swatch = { role: "legend", y, width: 20, height: 20 };
  const label = { role: "legend_label", y: y + 18, sizePx: 24, color: THEME.color.muted };
  return [
    rect({ ...swatch, x: RIGHT - 278, color: THEME.color.accent }),
    text({ ...label, value: "Successful", x: RIGHT - 250 }),
    rect({ ...swatch, x: RIGHT - 96, color: THEME.color.danger }),
    text({ ...label, value: "Failed", x: RIGHT - 68 }),
  ];
}

function heading(value: string, top: number): string {
  return text({ role: "heading", value, x: LEFT, y: top + 32, sizePx: 26, weight: 700 });
}

function markLength(cents: number, max: number, full: number): number {
  if (cents <= 0 || max <= 0) {
    return 0;
  }
  return Math.max(MIN_MARK_PX, round((cents / max) * full));
}

function text(input: IText): string {
  return (
    `<text data-role="${input.role}"${rowAttribute(input.row)} x="${input.x}" y="${input.y}" ` +
    `font-family="Inter" font-size="${input.sizePx}" font-weight="${input.weight ?? 400}" ` +
    `text-anchor="${input.anchor ?? "start"}" fill="${input.color ?? THEME.color.ink}">` +
    `${escapeXml(input.value)}</text>`
  );
}

function rect(input: IRect): string {
  return (
    `<rect data-role="${input.role}"${rowAttribute(input.row)} x="${input.x}" y="${input.y}" ` +
    `width="${input.width}" height="${input.height}" fill="${input.color}"/>`
  );
}

function rowAttribute(row: number | undefined): string {
  return row === undefined ? "" : ` data-row="${row}"`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
