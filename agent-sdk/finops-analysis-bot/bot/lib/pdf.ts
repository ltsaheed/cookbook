import PDFDocument from "pdfkit";

import { reportInstant } from "./dates.js";
import { formatCount, formatShare, formatUsd } from "./money.js";
import type { DailyReport, MoneyRow } from "./metrics.js";
import { sections, theme, type SectionId } from "./theme.js";

export type MarkRole =
  | "page_band"
  | "page_title"
  | "page_meta"
  | "page_source"
  | "page_summary"
  | "page_footer"
  | "section_title"
  | "section_definition"
  | "section_rule"
  | "tile_box"
  | "tile_label"
  | "tile_value"
  | "tile_caption"
  | "note"
  | "table_head_band"
  | "table_head"
  | "table_cell"
  | "table_empty"
  | "bar_label"
  | "bar"
  | "bar_value";

type MarkBase = {
  role: MarkRole;
  /** Null for page chrome: the header band and the footer. */
  section: SectionId | null;
  /** Zero-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  /** Row index within the section's table, tiles, or bar chart. */
  row?: number;
  column?: number;
};

export type TextMark = MarkBase & {
  kind: "text";
  /** The string as drawn, after it was cut to its box. */
  value: string;
  font: string;
  size: number;
  align: "left" | "right";
};

export type RectMark = MarkBase & { kind: "rect" };

export type LayoutMark = TextMark | RectMark;

export type RenderedPdf = {
  pdf: Buffer;
  lines: string[];
  /**
   * Every rectangle and string drawn, in draw order. It is recorded where the
   * draw call is made, so evals can check the design without parsing glyphs.
   */
  marks: LayoutMark[];
};

type Paint = {
  size: number;
  font: string;
  color: string;
  width: number;
  align?: "left" | "right";
  role: MarkRole;
  row?: number;
  column?: number;
};

type State = {
  doc: PDFKit.PDFDocument;
  report: DailyReport;
  y: number;
  page: number;
  section: SectionId | null;
  lines: string[];
  marks: LayoutMark[];
};

const ELLIPSIS = "...";
/** Helvetica is a standard PDF font. It draws printable ASCII and Latin-1 only. */
const UNDRAWABLE = /[^\x20-\x7E\xA0-\xFF]/gu;

const LEFT = theme.page.margin;
const WIDTH = theme.page.width - theme.page.margin * 2;

/**
 * Renders `report` and nothing else. Colours, fonts, and section order
 * come from theme.ts. The same report object always yields the same bytes.
 */
export function renderPdf(report: DailyReport): Promise<RenderedPdf> {
  return new Promise((resolve, reject) => {
    const fixed = reportInstant(report.reportDate);
    const lines: string[] = [];
    const marks: LayoutMark[] = [];
    const doc = new PDFDocument({
      size: [theme.page.width, theme.page.height],
      margin: theme.page.margin,
      compress: false,
      bufferPages: true,
      pdfVersion: "1.3",
      info: {
        Title: `Cursor FinOps daily ${report.reportDate}`,
        Author: "finops-analysis-bot",
        Subject: `${report.businessId} ${report.reportDate}`,
        Creator: "finops-analysis-bot",
        Producer: "finops-analysis-bot",
        CreationDate: fixed,
        ModDate: fixed,
      },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    doc.on("error", reject);
    doc.on("end", () => {
      resolve({ pdf: Buffer.concat(chunks), lines, marks });
    });
    const state: State = { doc, report, y: 0, page: 0, section: null, lines, marks };
    drawHeader(state);
    for (const section of sections) {
      drawSection(state, section.id);
    }
    stampFooters(state);
    doc.end();
  });
}

/**
 * Draws one line of text. A string wider than its box is cut and ends in
 * "..." so it cannot run into the next column. A character Helvetica cannot
 * draw becomes "?".
 */
function paint(state: State, value: string, x: number, y: number, options: Paint): void {
  const saved = state.doc.y;
  const align = options.align ?? "left";
  state.doc.font(options.font).fontSize(options.size).fillColor(options.color);
  const shown = fit(state.doc, value.replace(UNDRAWABLE, "?"), options.width);
  state.doc.text(shown, x, y, {
    width: options.width,
    height: options.size + 4,
    align,
    lineBreak: false,
  });
  state.doc.y = saved;
  state.lines.push(shown);
  state.marks.push({
    kind: "text",
    role: options.role,
    section: state.section,
    page: state.page,
    x,
    y,
    width: options.width,
    height: options.size + 4,
    color: options.color,
    row: options.row,
    column: options.column,
    value: shown,
    font: options.font,
    size: options.size,
    align,
  });
}

/** The longest prefix of `value` that fits `width` with "..." after it. */
function fit(doc: PDFKit.PDFDocument, value: string, width: number): string {
  if (doc.widthOfString(value) <= width) {
    return value;
  }
  let keep = 0;
  let over = value.length;
  while (over - keep > 1) {
    const middle = Math.floor((keep + over) / 2);
    if (doc.widthOfString(`${value.slice(0, middle)}${ELLIPSIS}`) <= width) {
      keep = middle;
    } else {
      over = middle;
    }
  }
  return `${value.slice(0, keep)}${ELLIPSIS}`;
}

function fill(
  state: State,
  box: { x: number; y: number; width: number; height: number },
  color: string,
  role: MarkRole,
  row?: number,
): void {
  state.doc.rect(box.x, box.y, box.width, box.height).fill(color);
  state.marks.push({ kind: "rect", role, section: state.section, page: state.page, ...box, color, row });
}

function drawHeader(state: State): void {
  const { report } = state;
  const section = state.section;
  state.section = null;
  fill(state, { x: 0, y: 0, width: theme.page.width, height: 56 }, theme.color.header, "page_band");
  paint(state, "Cursor FinOps daily", LEFT, 12, {
    size: 16,
    font: theme.font.bold,
    color: theme.color.headerText,
    width: 320,
    role: "page_title",
  });
  paint(state, `${report.reportDate} UTC  ${report.businessId}`, LEFT, 34, {
    size: 9,
    font: theme.font.regular,
    color: theme.color.headerText,
    width: 280,
    role: "page_meta",
  });
  paint(state, report.source, LEFT + 300, 34, {
    size: 9,
    font: theme.font.regular,
    color: theme.color.headerText,
    width: 215,
    align: "right",
    role: "page_source",
  });
  state.y = 68;
  paint(
    state,
    `Window ${report.windowStart} to ${report.windowEnd}. Turn spend ${formatUsd(report.turnSpendCents)}. Session spend ${formatUsd(report.sessionSpendCents)}.`,
    LEFT,
    state.y,
    { size: 8, font: theme.font.regular, color: theme.color.muted, width: WIDTH, role: "page_summary" },
  );
  state.y = 84;
  state.section = section;
}

function ensure(state: State, height: number): void {
  if (state.y + height <= theme.page.bottomLimit) {
    return;
  }
  state.doc.addPage();
  state.page += 1;
  drawHeader(state);
}

function heading(state: State, title: string, definition: string): void {
  ensure(state, 120);
  paint(state, title, LEFT, state.y, {
    size: 12,
    font: theme.font.bold,
    color: theme.color.ink,
    width: WIDTH,
    role: "section_title",
  });
  state.y += 16;
  const saved = state.doc.y;
  state.doc.font(theme.font.regular).fontSize(8).fillColor(theme.color.muted);
  state.doc.text(definition, LEFT, state.y, { width: WIDTH, height: 22 });
  state.doc.y = saved;
  state.lines.push(definition);
  state.marks.push({
    kind: "text",
    role: "section_definition",
    section: state.section,
    page: state.page,
    x: LEFT,
    y: state.y,
    width: WIDTH,
    height: 22,
    color: theme.color.muted,
    value: definition,
    font: theme.font.regular,
    size: 8,
    align: "left",
  });
  state.y += 24;
  fill(state, { x: LEFT, y: state.y, width: WIDTH, height: 1 }, theme.color.rule, "section_rule");
  state.y += 8;
}

function table(state: State, headers: readonly string[], rows: readonly (readonly string[])[], widths: readonly number[]): void {
  const drawHead = (): void => {
    ensure(state, 16);
    fill(state, { x: LEFT, y: state.y, width: WIDTH, height: 16 }, theme.color.band, "table_head_band");
    let x = LEFT + 4;
    headers.forEach((header, index) => {
      paint(state, header, x, state.y + 4, {
        size: 8,
        font: theme.font.bold,
        color: theme.color.ink,
        width: (widths[index] ?? 40) - 8,
        role: "table_head",
        column: index,
      });
      x += widths[index] ?? 0;
    });
    state.y += 16;
  };
  drawHead();
  if (rows.length === 0) {
    ensure(state, 16);
    paint(state, "No rows.", LEFT + 4, state.y + 3, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.muted,
      width: WIDTH - 8,
      role: "table_empty",
    });
    state.y += 20;
    return;
  }
  for (const [rowIndex, row] of rows.entries()) {
    if (state.y + 16 > theme.page.bottomLimit) {
      drawHead();
    }
    ensure(state, 16);
    let x = LEFT + 4;
    row.forEach((cell, index) => {
      paint(state, cell, x, state.y + 3, {
        size: 8,
        font: theme.font.regular,
        color: theme.color.ink,
        width: (widths[index] ?? 40) - 8,
        role: "table_cell",
        row: rowIndex,
        column: index,
      });
      x += widths[index] ?? 0;
    });
    state.y += 16;
  }
  state.y += 8;
}

function bars(state: State, rows: readonly MoneyRow[]): void {
  if (rows.length === 0) {
    return;
  }
  const max = Math.max(...rows.map((row) => row.cents), 1);
  for (const [index, row] of rows.entries()) {
    ensure(state, 14);
    const color = theme.color.bars[index % theme.color.bars.length] ?? theme.color.header;
    const barWidth = row.cents <= 0 ? 0 : Math.max(1, Math.round((row.cents / max) * 200));
    paint(state, row.key, LEFT, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: 120,
      role: "bar_label",
      row: index,
    });
    if (barWidth > 0) {
      fill(state, { x: LEFT + 128, y: state.y, width: barWidth, height: 8 }, color, "bar", index);
    }
    paint(state, formatUsd(row.cents), LEFT + 360, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: 80,
      role: "bar_value",
      row: index,
    });
    state.y += 14;
  }
  state.y += 6;
}

function moneyTable(state: State, rows: readonly MoneyRow[], keyLabel: string): void {
  const total = rows.reduce((sum, row) => sum + row.cents, 0);
  table(
    state,
    [keyLabel, "Count", "Cost", "Share"],
    rows.map((row) => [row.key, formatCount(row.count), formatUsd(row.cents), formatShare(row.cents, total)]),
    [280, 70, 80, 85],
  );
  bars(state, rows);
}

function drawSection(state: State, id: SectionId): void {
  const section = sections.find((item) => item.id === id);
  if (!section) {
    return;
  }
  state.section = id;
  heading(state, section.title, section.definition);
  const { report } = state;
  switch (id) {
    case "model_spend":
      drawModel(state, report);
      break;
    case "cost_per_category":
      moneyTable(state, report.byCategory, "Category");
      break;
    case "cost_per_feature":
      moneyTable(state, report.byFeature, "Feature");
      break;
    case "cost_per_bugfix":
      moneyTable(state, report.byBugfix, "Bugfix");
      break;
    case "breakdown_by_team":
      moneyTable(state, report.byTeam, "Team");
      break;
    case "expenditure_on_failures":
      drawFailures(state, report);
      break;
    case "tool_calls":
      moneyTable(state, report.byTool, "Tool");
      break;
    case "ticket_in_progress_to_failure":
      drawTickets(state, report);
      break;
    default: {
      const neverId: never = id;
      throw new Error(`Unhandled section ${String(neverId)}`);
    }
  }
  state.section = null;
}

function drawModel(state: State, report: DailyReport): void {
  const box = 123;
  const gap = 7;
  ensure(state, 52);
  const tiles = [
    ["Avg cost per turn", report.avgTurn, `${formatCount(report.turnCount)} turns`],
    ["Highest spending turn", formatUsd(report.highestTurn?.cents ?? 0), report.highestTurn ? report.highestTurn.id : "none"],
    ["Avg cost per session", report.avgSession, `${formatCount(report.sessionCount)} sessions`],
    [
      "Highest spending session",
      formatUsd(report.highestSession?.cents ?? 0),
      report.highestSession ? report.highestSession.id : "none",
    ],
  ];
  tiles.forEach((tile, index) => {
    const x = LEFT + index * (box + gap);
    fill(state, { x, y: state.y, width: box, height: 46 }, theme.color.band, "tile_box", index);
    paint(state, tile[0] ?? "", x + 6, state.y + 4, {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: box - 12,
      role: "tile_label",
      row: index,
    });
    paint(state, tile[1] ?? "", x + 6, state.y + 16, {
      size: 9,
      font: theme.font.bold,
      color: theme.color.ink,
      width: box - 12,
      role: "tile_value",
      row: index,
    });
    paint(state, tile[2] ?? "", x + 6, state.y + 30, {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: box - 12,
      role: "tile_caption",
      row: index,
    });
  });
  state.y += 56;
  const total = report.byModel.reduce((sum, row) => sum + row.cents, 0);
  table(
    state,
    ["Model", "Turns", "Input", "Output", "Cost", "Share"],
    report.byModel.map((row) => [
      row.key,
      formatCount(row.count),
      formatCount(row.inputTokens),
      formatCount(row.outputTokens),
      formatUsd(row.cents),
      formatShare(row.cents, total),
    ]),
    [130, 55, 70, 70, 90, 100],
  );
  bars(state, report.byModel);
}

function drawFailures(state: State, report: DailyReport): void {
  ensure(state, 28);
  paint(
    state,
    `Turn failure spend ${formatUsd(report.failureSpendCents)} (${report.failureShare} of turn spend), ${formatCount(report.failureTurnCount)} turns.`,
    LEFT,
    state.y,
    { size: 8, font: theme.font.regular, color: theme.color.danger, width: WIDTH, role: "note", row: 0 },
  );
  state.y += 12;
  paint(
    state,
    `Session failure spend ${formatUsd(report.failureSessionSpendCents)} across ${formatCount(report.failureSessionCount)} sessions. Not added to the turn total.`,
    LEFT,
    state.y,
    { size: 8, font: theme.font.regular, color: theme.color.ink, width: WIDTH, role: "note", row: 1 },
  );
  state.y += 16;
  table(
    state,
    ["Turn", "Model", "Team", "Ticket", "Cost"],
    report.failureTurns.map((row) => [row.id, row.model, row.team, row.ticketId, formatUsd(row.cents)]),
    [110, 130, 90, 95, 90],
  );
  bars(state, [
    { key: "success", cents: report.successSpendCents, count: report.turnCount - report.failureTurnCount },
    { key: "failure", cents: report.failureSpendCents, count: report.failureTurnCount },
  ]);
}

function drawTickets(state: State, report: DailyReport): void {
  ensure(state, 14);
  paint(
    state,
    `${formatCount(report.ticketFailureCount)} tickets, ${formatUsd(report.ticketFailureSpendCents)}.`,
    LEFT,
    state.y,
    { size: 8, font: theme.font.regular, color: theme.color.ink, width: WIDTH, role: "note", row: 0 },
  );
  state.y += 14;
  table(
    state,
    ["Ticket", "Turns", "Cost"],
    report.tickets.map((row) => [row.id, formatCount(row.turns), formatUsd(row.cents)]),
    [250, 120, 145],
  );
  bars(
    state,
    report.tickets.map((row) => ({ key: row.id, cents: row.cents, count: row.turns })),
  );
}

const FOOTER_NOTE = "Same rows always produce the same PDF.";

function stampFooters(state: State): void {
  const range = state.doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    state.doc.switchToPage(index);
    const bottom = state.doc.page.margins.bottom;
    state.doc.page.margins.bottom = 0;
    const label = `Page ${index + 1} of ${range.count}`;
    const saved = state.doc.y;
    state.doc.font(theme.font.regular).fontSize(8).fillColor(theme.color.muted);
    state.doc.text(label, LEFT, 818, { lineBreak: false, width: 120, height: 12 });
    state.doc.text(FOOTER_NOTE, LEFT + 140, 818, {
      lineBreak: false,
      width: 375,
      height: 12,
      align: "right",
    });
    state.doc.y = saved;
    state.doc.page.margins.bottom = bottom;
    state.lines.push(label);
    const footer = {
      kind: "text" as const,
      role: "page_footer" as const,
      section: null,
      page: index,
      y: 818,
      height: 12,
      color: theme.color.muted,
      font: theme.font.regular,
      size: 8,
    };
    state.marks.push(
      { ...footer, x: LEFT, width: 120, value: label, align: "left" },
      { ...footer, x: LEFT + 140, width: 375, value: FOOTER_NOTE, align: "right" },
    );
  }
}
