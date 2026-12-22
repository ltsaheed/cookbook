import PDFDocument from "pdfkit";

import { reportInstant } from "./dates.js";
import { formatCount, formatShare, formatUsd } from "./money.js";
import type { DailyReport, MoneyRow } from "./metrics.js";
import { sections, theme, type SectionId } from "./theme.js";

export type RenderedPdf = {
  pdf: Buffer;
  lines: string[];
};

type Paint = {
  size: number;
  font: string;
  color: string;
  width: number;
  align?: "left" | "right";
};

type State = {
  doc: PDFKit.PDFDocument;
  report: DailyReport;
  y: number;
  lines: string[];
};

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
      resolve({ pdf: Buffer.concat(chunks), lines });
    });
    const state: State = { doc, report, y: 0, lines };
    drawHeader(state);
    for (const section of sections) {
      drawSection(state, section.id);
    }
    stampFooters(state);
    doc.end();
  });
}

function paint(state: State, value: string, x: number, y: number, options: Paint): void {
  const saved = state.doc.y;
  state.doc.font(options.font).fontSize(options.size).fillColor(options.color);
  state.doc.text(value, x, y, {
    width: options.width,
    height: options.size + 4,
    align: options.align ?? "left",
    lineBreak: false,
  });
  state.doc.y = saved;
  state.lines.push(value);
}

function drawHeader(state: State): void {
  const { report } = state;
  state.doc.rect(0, 0, theme.page.width, 56).fill(theme.color.header);
  paint(state, "Cursor FinOps daily", LEFT, 12, {
    size: 16,
    font: theme.font.bold,
    color: theme.color.headerText,
    width: 320,
  });
  paint(state, `${report.reportDate} UTC  ${report.businessId}`, LEFT, 34, {
    size: 9,
    font: theme.font.regular,
    color: theme.color.headerText,
    width: 280,
  });
  paint(state, report.source, LEFT + 300, 34, {
    size: 9,
    font: theme.font.regular,
    color: theme.color.headerText,
    width: 215,
    align: "right",
  });
  state.y = 68;
  paint(
    state,
    `Window ${report.windowStart} to ${report.windowEnd}. Turn spend ${formatUsd(report.turnSpendCents)}. Session spend ${formatUsd(report.sessionSpendCents)}.`,
    LEFT,
    state.y,
    { size: 8, font: theme.font.regular, color: theme.color.muted, width: WIDTH },
  );
  state.y = 84;
}

function ensure(state: State, height: number): void {
  if (state.y + height <= theme.page.bottomLimit) {
    return;
  }
  state.doc.addPage();
  drawHeader(state);
}

function heading(state: State, title: string, definition: string): void {
  ensure(state, 120);
  paint(state, title, LEFT, state.y, {
    size: 12,
    font: theme.font.bold,
    color: theme.color.ink,
    width: WIDTH,
  });
  state.y += 16;
  const saved = state.doc.y;
  state.doc.font(theme.font.regular).fontSize(8).fillColor(theme.color.muted);
  state.doc.text(definition, LEFT, state.y, { width: WIDTH, height: 22 });
  state.doc.y = saved;
  state.lines.push(definition);
  state.y += 24;
  state.doc.rect(LEFT, state.y, WIDTH, 1).fill(theme.color.rule);
  state.y += 8;
}

function table(state: State, headers: readonly string[], rows: readonly (readonly string[])[], widths: readonly number[]): void {
  const drawHead = (): void => {
    ensure(state, 16);
    state.doc.rect(LEFT, state.y, WIDTH, 16).fill(theme.color.band);
    let x = LEFT + 4;
    headers.forEach((header, index) => {
      paint(state, header, x, state.y + 4, {
        size: 8,
        font: theme.font.bold,
        color: theme.color.ink,
        width: (widths[index] ?? 40) - 8,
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
    });
    state.y += 20;
    return;
  }
  for (const row of rows) {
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
    paint(state, clip(row.key, 22), LEFT, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: 120,
    });
    if (barWidth > 0) {
      state.doc.rect(LEFT + 128, state.y, barWidth, 8).fill(color);
    }
    paint(state, formatUsd(row.cents), LEFT + 360, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: 80,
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
    rows.map((row) => [clip(row.key, 32), formatCount(row.count), formatUsd(row.cents), formatShare(row.cents, total)]),
    [280, 70, 80, 85],
  );
  bars(state, rows);
}

function drawSection(state: State, id: SectionId): void {
  const section = sections.find((item) => item.id === id);
  if (!section) {
    return;
  }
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
    state.doc.rect(x, state.y, box, 46).fill(theme.color.band);
    paint(state, tile[0] ?? "", x + 6, state.y + 4, {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: box - 12,
    });
    paint(state, tile[1] ?? "", x + 6, state.y + 16, {
      size: 9,
      font: theme.font.bold,
      color: theme.color.ink,
      width: box - 12,
    });
    paint(state, tile[2] ?? "", x + 6, state.y + 30, {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: box - 12,
    });
  });
  state.y += 56;
  const total = report.byModel.reduce((sum, row) => sum + row.cents, 0);
  table(
    state,
    ["Model", "Turns", "Input", "Output", "Cost", "Share"],
    report.byModel.map((row) => [
      clip(row.key, 18),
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
    { size: 8, font: theme.font.regular, color: theme.color.danger, width: WIDTH },
  );
  state.y += 12;
  paint(
    state,
    `Session failure spend ${formatUsd(report.failureSessionSpendCents)} across ${formatCount(report.failureSessionCount)} sessions. Not added to the turn total.`,
    LEFT,
    state.y,
    { size: 8, font: theme.font.regular, color: theme.color.ink, width: WIDTH },
  );
  state.y += 16;
  table(
    state,
    ["Turn", "Model", "Team", "Ticket", "Cost"],
    report.failureTurns.map((row) => [row.id, clip(row.model, 18), clip(row.team, 14), row.ticketId, formatUsd(row.cents)]),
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
    { size: 8, font: theme.font.regular, color: theme.color.ink, width: WIDTH },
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
    state.doc.text("Same rows always produce the same PDF.", LEFT + 140, 818, {
      lineBreak: false,
      width: 375,
      height: 12,
      align: "right",
    });
    state.doc.y = saved;
    state.doc.page.margins.bottom = bottom;
    state.lines.push(label);
  }
}

function clip(value: string, max: number): string {
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, Math.max(0, max - 3))}...`;
}
