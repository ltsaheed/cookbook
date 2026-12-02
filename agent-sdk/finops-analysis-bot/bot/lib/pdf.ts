import PDFDocument from "pdfkit";

import type { DataSource } from "./config.js";
import { longUtcDate, minuteLabel, reportInstant } from "./dates.js";
import { drawLogo } from "./logo.js";
import { formatCount, formatShare, formatUsd } from "./money.js";
import type { DailyReport, MoneyRow } from "./metrics.js";
import { sections, theme, type SectionId } from "./theme.js";

export type RenderedPdf = {
  pdf: Buffer;
  lines: string[];
  pageCount: number;
};

type Align = "left" | "right";

type Paint = {
  size: number;
  font: string;
  color: string;
  width: number;
  align?: Align;
  tracking?: number;
};

type Column = {
  label: string;
  width: number;
  align?: Align;
};

type Tile = {
  label: string;
  value: string;
  note: string;
  tone?: "accent" | "danger";
};

type Bar = MoneyRow & { color?: string };

type State = {
  doc: PDFKit.PDFDocument;
  report: DailyReport;
  y: number;
  lines: string[];
  sectionPages: Map<SectionId, number>;
};

const LEFT = theme.page.margin;
const WIDTH = theme.page.width - theme.page.margin * 2;
const CELL_PAD = 6;
const HEAD_HEIGHT = 18;
const ROW_HEIGHT = 18;
const TILE_GAP = 8;
const BAR_CAPTION = 14;
const HEADING_HEIGHT = 50;
const TABLE_OPENING = HEAD_HEIGHT + ROW_HEIGHT * 2;
const TILES_OPENING = 60 + TABLE_OPENING;
const BAR_ROW = 14;

const moneyColumns = (keyLabel: string): Column[] => [
  { label: keyLabel, width: 259 },
  { label: "Count", width: 80, align: "right" },
  { label: "Cost", width: 80, align: "right" },
  { label: "Share", width: 80, align: "right" },
];

/**
 * Renders `report` and nothing else. Page 1 is the cover with the day's
 * results; the sections follow in theme.ts order. Every page carries the
 * logo header and a numbered footer. The same report object always yields
 * the same bytes.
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
    let pageCount = 0;
    doc.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    doc.on("error", reject);
    doc.on("end", () => {
      resolve({ pdf: Buffer.concat(chunks), lines, pageCount });
    });
    const state: State = { doc, report, y: 0, lines, sectionPages: new Map() };
    drawCover(state);
    addContentPage(state);
    sections.forEach((section, index) => {
      drawSection(state, section.id, index);
    });
    drawContents(state);
    pageCount = stampFooters(state);
    doc.end();
  });
}

function paint(state: State, value: string, x: number, y: number, options: Paint): void {
  const { doc } = state;
  const saved = doc.y;
  const tracking = options.tracking ?? 0;
  doc.font(options.font).fontSize(options.size).fillColor(options.color);
  const text = fit(doc, value, options.width, tracking);
  doc.text(text, x, y, {
    width: options.width,
    height: options.size + 4,
    align: options.align ?? "left",
    lineBreak: false,
    characterSpacing: tracking,
  });
  doc.y = saved;
  state.lines.push(text);
}

/** Shortens a value that would overrun its box. Uses the font already set on `doc`. */
function fit(doc: PDFKit.PDFDocument, value: string, width: number, tracking: number): string {
  const measure = (text: string): number => doc.widthOfString(text, { characterSpacing: tracking });
  if (measure(value) <= width) {
    return value;
  }
  let end = value.length - 1;
  while (end > 1 && measure(`${value.slice(0, end)}...`) > width) {
    end -= 1;
  }
  return `${value.slice(0, end)}...`;
}

function paragraph(state: State, value: string, color: string): void {
  const { doc } = state;
  const saved = doc.y;
  doc.font(theme.font.regular).fontSize(8).fillColor(color);
  const height = doc.heightOfString(value, { width: WIDTH });
  doc.text(value, LEFT, state.y, { width: WIDTH });
  doc.y = saved;
  state.lines.push(value);
  state.y += Math.ceil(height);
}

function drawPageHeader(state: State, onCover: boolean): void {
  const { doc, report } = state;
  drawLogo(doc, LEFT, theme.header.logoTop, theme.header.logoWidth, {
    wordmark: onCover ? theme.color.white : theme.color.accent,
    swoosh: onCover ? theme.color.coverMuted : theme.color.logoSwoosh,
  });
  paint(state, theme.title, LEFT + 200, 25, {
    size: 8,
    font: theme.font.bold,
    color: onCover ? theme.color.white : theme.color.ink,
    width: WIDTH - 200,
    align: "right",
  });
  paint(state, `${report.reportDate} UTC  |  ${report.businessId}`, LEFT + 200, 36, {
    size: 7.5,
    font: theme.font.regular,
    color: onCover ? theme.color.coverMuted : theme.color.muted,
    width: WIDTH - 200,
    align: "right",
  });
  if (!onCover) {
    doc.rect(LEFT, theme.header.ruleY, WIDTH, 0.75).fill(theme.color.rule);
  }
}

function addContentPage(state: State): void {
  state.doc.addPage();
  drawPageHeader(state, false);
  state.y = theme.page.contentTop;
}

function ensure(state: State, height: number): void {
  if (state.y + height > theme.page.bottomLimit) {
    addContentPage(state);
  }
}

function drawCover(state: State): void {
  const { doc, report } = state;
  doc.rect(0, 0, theme.page.width, theme.cover.bandHeight).fill(theme.color.coverBand);
  drawPageHeader(state, true);
  doc.rect(LEFT, 122, 28, 2).fill(theme.color.white);
  paint(state, theme.coverEyebrow, LEFT, 136, {
    size: 8,
    font: theme.font.bold,
    color: theme.color.coverMuted,
    width: WIDTH,
    tracking: 0.6,
  });
  paint(state, theme.coverTitle, LEFT, 150, {
    size: 32,
    font: theme.font.bold,
    color: theme.color.white,
    width: WIDTH,
  });
  paint(state, longUtcDate(report.reportDate), LEFT, 194, {
    size: 15,
    font: theme.font.regular,
    color: theme.color.white,
    width: WIDTH,
  });
  paint(state, "Reporting window 00:00 to 24:00 UTC", LEFT, 218, {
    size: 9,
    font: theme.font.regular,
    color: theme.color.coverMuted,
    width: WIDTH,
  });

  const facts: [string, string, number][] = [
    ["REPORT DATE", report.reportDate, 100],
    ["BUSINESS", report.businessId, 100],
    ["DATA SOURCE", sourceLabel(report.source), 100],
    ["WINDOW (UTC)", `${minuteLabel(report.windowStart)} to ${minuteLabel(report.windowEnd)}`, 199],
  ];
  let x = LEFT;
  for (const [label, value, width] of facts) {
    paint(state, label, x, 292, {
      size: 7,
      font: theme.font.bold,
      color: theme.color.muted,
      width: width - 8,
      tracking: 0.5,
    });
    paint(state, value, x, 304, {
      size: 10,
      font: theme.font.bold,
      color: theme.color.ink,
      width: width - 8,
    });
    x += width;
  }
  doc.rect(LEFT, 326, WIDTH, 0.75).fill(theme.color.rule);

  state.y = 346;
  coverHeading(
    state,
    "Results for the day",
    `Computed from ${countOf(report.turnCount, "turn run")} and ${countOf(report.sessionCount, "session run")}. Session cost is shown beside turn spend and is not added to it.`,
  );
  tiles(state, coverTiles(report), 4, false);

  state.y = 540;
  coverHeading(state, "Where the spend went", "The largest model, category, and team by turn cost. Share is of turn spend.");
  const leaders: [string, MoneyRow | undefined][] = [
    ["Model", report.byModel[0]],
    ["Category", report.byCategory[0]],
    ["Team", report.byTeam[0]],
  ];
  table(
    state,
    [
      { label: "Dimension", width: 110 },
      { label: "Leader", width: 169 },
      { label: "Turns", width: 60, align: "right" },
      { label: "Cost", width: 80, align: "right" },
      { label: "Share", width: 80, align: "right" },
    ],
    leaders.flatMap(([label, row]) =>
      row
        ? [[label, row.key, formatCount(row.count), formatUsd(row.cents), formatShare(row.cents, report.turnSpendCents)]]
        : [],
    ),
  );
}

function coverHeading(state: State, title: string, note: string): void {
  paint(state, title, LEFT, state.y, {
    size: 13,
    font: theme.font.bold,
    color: theme.color.ink,
    width: WIDTH,
  });
  paint(state, note, LEFT, state.y + 18, {
    size: 8,
    font: theme.font.regular,
    color: theme.color.muted,
    width: WIDTH,
  });
  state.y += 38;
}

function coverTiles(report: DailyReport): Tile[] {
  return [
    { label: "Turn spend", value: formatUsd(report.turnSpendCents), note: countOf(report.turnCount, "turn") },
    {
      label: "Session spend",
      value: formatUsd(report.sessionSpendCents),
      note: countOf(report.sessionCount, "session"),
    },
    { label: "Avg cost per turn", value: report.avgTurn, note: "Turn spend / turns" },
    { label: "Avg cost per session", value: report.avgSession, note: "Session spend / sessions" },
    {
      label: "Failure spend",
      value: formatUsd(report.failureSpendCents),
      note: `${report.failureShare} of turn spend, ${countOf(report.failureTurnCount, "turn")}`,
      tone: "danger",
    },
    {
      label: "In-progress to failure",
      value: formatUsd(report.ticketFailureSpendCents),
      note: countOf(report.ticketFailureCount, "ticket"),
      tone: "danger",
    },
    {
      label: "Highest spending turn",
      value: formatUsd(report.highestTurn?.cents ?? 0),
      note: report.highestTurn ? `${report.highestTurn.id}, ${report.highestTurn.model}` : "none",
    },
    {
      label: "Highest spending session",
      value: formatUsd(report.highestSession?.cents ?? 0),
      note: report.highestSession ? `${report.highestSession.id}, ${report.highestSession.model}` : "none",
    },
  ];
}

/** Drawn last, on page 1, once each section's page is known. */
function drawContents(state: State): void {
  state.doc.switchToPage(0);
  paint(state, "Contents", LEFT, 672, {
    size: 13,
    font: theme.font.bold,
    color: theme.color.ink,
    width: WIDTH,
  });
  const perColumn = Math.ceil(sections.length / 2);
  const columnWidth = (WIDTH - 24) / 2;
  sections.forEach((section, index) => {
    const x = LEFT + Math.floor(index / perColumn) * (columnWidth + 24);
    const y = 696 + (index % perColumn) * 17;
    paint(state, sectionNumber(index), x, y + 0.5, {
      size: 8,
      font: theme.font.bold,
      color: theme.color.accent,
      width: 18,
    });
    paint(state, section.title, x + 20, y, {
      size: 9,
      font: theme.font.regular,
      color: theme.color.ink,
      width: columnWidth - 60,
    });
    paint(state, String(state.sectionPages.get(section.id) ?? 0), x + columnWidth - 36, y, {
      size: 9,
      font: theme.font.regular,
      color: theme.color.muted,
      width: 36,
      align: "right",
    });
    state.doc.rect(x, y + 13, columnWidth, 0.5).fill(theme.color.rule);
  });
}

/** Starts a new page when the heading and the section's first block would not fit together. */
function heading(state: State, index: number, title: string, definition: string, opening: number): void {
  if (state.y > theme.page.contentTop) {
    state.y += 10;
  }
  ensure(state, HEADING_HEIGHT + opening);
  paint(state, `SECTION ${sectionNumber(index)}`, LEFT, state.y, {
    size: 7,
    font: theme.font.bold,
    color: theme.color.accent,
    width: WIDTH,
    tracking: 1,
  });
  state.y += 11;
  paint(state, title, LEFT, state.y, {
    size: 13,
    font: theme.font.bold,
    color: theme.color.ink,
    width: WIDTH,
  });
  state.y += 18;
  paragraph(state, definition, theme.color.muted);
  state.y += 8;
}

function cells(
  state: State,
  columns: readonly Column[],
  values: readonly string[],
  y: number,
  style: Pick<Paint, "size" | "font" | "color" | "tracking">,
): void {
  let x = LEFT;
  columns.forEach((column, index) => {
    paint(state, values[index] ?? "", x + CELL_PAD, y, {
      ...style,
      width: column.width - CELL_PAD * 2,
      align: column.align,
    });
    x += column.width;
  });
}

function table(
  state: State,
  columns: readonly Column[],
  rows: readonly (readonly string[])[],
  total?: readonly string[],
): void {
  const { doc } = state;
  const head = (): void => {
    cells(
      state,
      columns,
      columns.map((column) => column.label.toUpperCase()),
      state.y + 6,
      { size: 7, font: theme.font.bold, color: theme.color.muted, tracking: 0.5 },
    );
    state.y += HEAD_HEIGHT;
    doc.rect(LEFT, state.y - 0.75, WIDTH, 0.75).fill(theme.color.ink);
  };
  ensure(state, HEAD_HEIGHT + ROW_HEIGHT);
  head();
  if (rows.length === 0) {
    paint(state, "No rows.", LEFT + CELL_PAD, state.y + 5, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.muted,
      width: WIDTH - CELL_PAD * 2,
    });
    state.y += ROW_HEIGHT + 10;
    return;
  }
  const nextRow = (): void => {
    if (state.y + ROW_HEIGHT > theme.page.bottomLimit) {
      addContentPage(state);
      head();
    }
  };
  for (const row of rows) {
    nextRow();
    cells(state, columns, row, state.y + 5, { size: 8, font: theme.font.regular, color: theme.color.ink });
    state.y += ROW_HEIGHT;
    doc.rect(LEFT, state.y - 0.5, WIDTH, 0.5).fill(theme.color.rule);
  }
  if (total) {
    nextRow();
    doc.rect(LEFT, state.y, WIDTH, ROW_HEIGHT).fill(theme.color.band);
    cells(state, columns, total, state.y + 5, { size: 8, font: theme.font.bold, color: theme.color.ink });
    state.y += ROW_HEIGHT;
  }
  state.y += 10;
}

function tiles(state: State, items: readonly Tile[], perRow: number, compact: boolean): void {
  const { doc } = state;
  const width = (WIDTH - TILE_GAP * (perRow - 1)) / perRow;
  const height = compact ? 48 : 62;
  const rowCount = Math.ceil(items.length / perRow);
  ensure(state, rowCount * (height + TILE_GAP));
  items.forEach((item, index) => {
    const x = LEFT + (index % perRow) * (width + TILE_GAP);
    const y = state.y + Math.floor(index / perRow) * (height + TILE_GAP);
    doc.rect(x, y, width, height).fill(theme.color.band);
    doc.rect(x, y, width, 2).fill(item.tone === "danger" ? theme.color.danger : theme.color.accent);
    paint(state, item.label, x + 10, y + (compact ? 9 : 11), {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: width - 20,
    });
    paint(state, item.value, x + 10, y + (compact ? 20 : 24), {
      size: compact ? 11 : 15,
      font: theme.font.bold,
      color: theme.color.ink,
      width: width - 20,
    });
    paint(state, item.note, x + 10, y + (compact ? 35 : 45), {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: width - 20,
    });
  });
  state.y += rowCount * (height + TILE_GAP) + 4;
}

/** A captioned bar chart. Kept on one page whenever the whole chart fits on one. */
function bars(state: State, caption: string, rows: readonly Bar[]): void {
  if (rows.length === 0) {
    return;
  }
  const trackX = LEFT + 140;
  const trackWidth = 259;
  const max = Math.max(...rows.map((row) => row.cents), 1);
  const chartHeight = BAR_CAPTION + rows.length * BAR_ROW;
  ensure(state, chartHeight <= theme.page.bottomLimit - theme.page.contentTop ? chartHeight : BAR_CAPTION + BAR_ROW);
  paint(state, caption.toUpperCase(), LEFT + CELL_PAD, state.y, {
    size: 7,
    font: theme.font.bold,
    color: theme.color.muted,
    width: WIDTH - CELL_PAD * 2,
    tracking: 0.5,
  });
  state.y += BAR_CAPTION;
  for (const row of rows) {
    ensure(state, BAR_ROW);
    const barWidth = row.cents <= 0 ? 0 : Math.max(1, Math.round((row.cents / max) * trackWidth));
    paint(state, row.key, LEFT + CELL_PAD, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: 128,
    });
    state.doc.rect(trackX, state.y + 0.5, trackWidth, 7).fill(theme.color.band);
    if (barWidth > 0) {
      state.doc.rect(trackX, state.y + 0.5, barWidth, 7).fill(row.color ?? theme.color.accent);
    }
    paint(state, formatUsd(row.cents), trackX + trackWidth + 8, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: WIDTH - 140 - trackWidth - 8 - CELL_PAD,
      align: "right",
    });
    state.y += BAR_ROW;
  }
  state.y += 6;
}

function moneyTable(state: State, rows: readonly MoneyRow[], keyLabel: string): void {
  const total = rows.reduce((sum, row) => sum + row.cents, 0);
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  table(
    state,
    moneyColumns(keyLabel),
    rows.map((row) => [row.key, formatCount(row.count), formatUsd(row.cents), formatShare(row.cents, total)]),
    rows.length > 0 ? ["Total", formatCount(count), formatUsd(total), formatShare(total, total)] : undefined,
  );
  bars(state, `Cost by ${keyLabel}`, rows);
}

function drawSection(state: State, id: SectionId, index: number): void {
  const section = sections.find((item) => item.id === id);
  if (!section) {
    return;
  }
  const opening = id === "model_spend" || id === "expenditure_on_failures" ? TILES_OPENING : TABLE_OPENING;
  heading(state, index, section.title, section.definition, opening);
  state.sectionPages.set(id, state.doc.bufferedPageRange().count);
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
  tiles(
    state,
    [
      { label: "Avg cost per turn", value: report.avgTurn, note: countOf(report.turnCount, "turn") },
      {
        label: "Highest spending turn",
        value: formatUsd(report.highestTurn?.cents ?? 0),
        note: report.highestTurn ? report.highestTurn.id : "none",
      },
      { label: "Avg cost per session", value: report.avgSession, note: countOf(report.sessionCount, "session") },
      {
        label: "Highest spending session",
        value: formatUsd(report.highestSession?.cents ?? 0),
        note: report.highestSession ? report.highestSession.id : "none",
      },
    ],
    4,
    true,
  );
  const total = report.byModel.reduce((sum, row) => sum + row.cents, 0);
  table(
    state,
    [
      { label: "Model", width: 139 },
      { label: "Turns", width: 60, align: "right" },
      { label: "Input tokens", width: 80, align: "right" },
      { label: "Output tokens", width: 80, align: "right" },
      { label: "Cost", width: 70, align: "right" },
      { label: "Share", width: 70, align: "right" },
    ],
    report.byModel.map((row) => [
      row.key,
      formatCount(row.count),
      formatCount(row.inputTokens),
      formatCount(row.outputTokens),
      formatUsd(row.cents),
      formatShare(row.cents, total),
    ]),
    report.byModel.length > 0
      ? [
          "Total",
          formatCount(report.byModel.reduce((sum, row) => sum + row.count, 0)),
          formatCount(report.byModel.reduce((sum, row) => sum + row.inputTokens, 0)),
          formatCount(report.byModel.reduce((sum, row) => sum + row.outputTokens, 0)),
          formatUsd(total),
          formatShare(total, total),
        ]
      : undefined,
  );
  bars(state, "Cost by model", report.byModel);
}

function drawFailures(state: State, report: DailyReport): void {
  const successTurns = report.turnCount - report.failureTurnCount;
  tiles(
    state,
    [
      {
        label: "Turn failure spend",
        value: formatUsd(report.failureSpendCents),
        note: `${report.failureShare} of turn spend, ${countOf(report.failureTurnCount, "turn")}`,
        tone: "danger",
      },
      {
        label: "Successful turn spend",
        value: formatUsd(report.successSpendCents),
        note: countOf(successTurns, "turn"),
      },
      {
        label: "Session failure spend",
        value: formatUsd(report.failureSessionSpendCents),
        note: `${countOf(report.failureSessionCount, "session")}, not added to the turn total`,
        tone: "danger",
      },
    ],
    3,
    true,
  );
  table(
    state,
    [
      { label: "Turn", width: 110 },
      { label: "Model", width: 139 },
      { label: "Team", width: 100 },
      { label: "Ticket", width: 80 },
      { label: "Cost", width: 70, align: "right" },
    ],
    report.failureTurns.map((row) => [row.id, row.model, row.team, row.ticketId, formatUsd(row.cents)]),
    report.failureTurns.length > 0 ? ["Total", "", "", "", formatUsd(report.failureSpendCents)] : undefined,
  );
  bars(state, "Turn spend by outcome", [
    { key: "success", cents: report.successSpendCents, count: successTurns },
    { key: "failure", cents: report.failureSpendCents, count: report.failureTurnCount, color: theme.color.danger },
  ]);
}

function drawTickets(state: State, report: DailyReport): void {
  ensure(state, 16);
  paint(
    state,
    `${countOf(report.ticketFailureCount, "ticket")}, ${formatUsd(report.ticketFailureSpendCents)} in total.`,
    LEFT,
    state.y,
    { size: 8, font: theme.font.bold, color: theme.color.ink, width: WIDTH },
  );
  state.y += 16;
  table(
    state,
    [
      { label: "Ticket", width: 259 },
      { label: "Turns", width: 120, align: "right" },
      { label: "Cost", width: 120, align: "right" },
    ],
    report.tickets.map((row) => [row.id, formatCount(row.turns), formatUsd(row.cents)]),
    report.tickets.length > 0
      ? [
          "Total",
          formatCount(report.tickets.reduce((sum, row) => sum + row.turns, 0)),
          formatUsd(report.ticketFailureSpendCents),
        ]
      : undefined,
  );
  bars(
    state,
    "Cost by ticket",
    report.tickets.map((row) => ({ key: row.id, cents: row.cents, count: row.turns, color: theme.color.danger })),
  );
}

function stampFooters(state: State): number {
  const { doc, report } = state;
  const range = doc.bufferedPageRange();
  const left = `${report.businessId}  |  ${report.reportDate} UTC  |  Source: ${sourceLabel(report.source)}`;
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(index);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.rect(LEFT, theme.footer.ruleY, WIDTH, 0.75).fill(theme.color.rule);
    paint(state, left, LEFT, theme.footer.textY, {
      size: 7.5,
      font: theme.font.regular,
      color: theme.color.muted,
      width: WIDTH - 100,
    });
    paint(state, `Page ${index + 1} of ${range.count}`, LEFT + WIDTH - 90, theme.footer.textY, {
      size: 7.5,
      font: theme.font.regular,
      color: theme.color.muted,
      width: 90,
      align: "right",
    });
    doc.page.margins.bottom = bottom;
  }
  return range.count;
}

function sectionNumber(index: number): string {
  return String(index + 1).padStart(2, "0");
}

function countOf(value: number, noun: string): string {
  return `${formatCount(value)} ${noun}${value === 1 ? "" : "s"}`;
}

function sourceLabel(source: DataSource): string {
  switch (source) {
    case "sample":
      return "Sample data";
    case "supabase":
      return "Supabase";
    default: {
      const neverSource: never = source;
      throw new Error(`Unknown data source ${String(neverSource)}`);
    }
  }
}
