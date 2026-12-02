import PDFDocument from "pdfkit";

import type { DataSource } from "./config.js";
import { longUtcDate, minuteLabel, reportInstant } from "./dates.js";
import { drawLogo } from "./logo.js";
import { formatCount, formatShare, formatUsd } from "./money.js";
import type { DailyReport, MoneyRow } from "./metrics.js";
import { businessLabel, sections, theme, type SectionId } from "./theme.js";

export type MarkRole =
  | "cover_band"
  | "cover_rule"
  | "cover_text"
  | "cover_fact_label"
  | "cover_fact_value"
  | "cover_heading"
  | "cover_note"
  | "contents_title"
  | "contents_number"
  | "contents_label"
  | "contents_page"
  | "contents_rule"
  | "page_title"
  | "page_meta"
  | "page_rule"
  | "footer_rule"
  | "footer_source"
  | "footer_page"
  | "section_eyebrow"
  | "section_title"
  | "section_definition"
  | "tile_box"
  | "tile_accent"
  | "tile_label"
  | "tile_value"
  | "tile_note"
  | "note"
  | "table_head"
  | "table_head_rule"
  | "table_cell"
  | "table_row_rule"
  | "table_total_band"
  | "table_total"
  | "table_empty"
  | "bar_caption"
  | "bar_label"
  | "bar_track"
  | "bar"
  | "bar_value";

/** A report section, the cover, or "page" for the header and footer on every page. */
export type MarkSection = SectionId | "cover" | "page";

type Align = "left" | "right";

type MarkBase = {
  role: MarkRole;
  section: MarkSection;
  /** Zero-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  /** Row index within the table, the tiles, or the bar chart. */
  row?: number;
  column?: number;
};

export type TextMark = MarkBase & {
  kind: "text";
  /** The string as drawn, after it was cut to its box. */
  value: string;
  font: string;
  size: number;
  align: Align;
  tracking: number;
};

export type RectMark = MarkBase & { kind: "rect" };

export type LayoutMark = TextMark | RectMark;

export type RenderedPdf = {
  pdf: Buffer;
  lines: string[];
  pageCount: number;
  /**
   * Every rectangle and string drawn, in draw order, apart from the logo
   * outlines. Each is recorded where its draw call is made, so evals can
   * check the design without parsing glyphs.
   */
  marks: LayoutMark[];
};

type Paint = {
  size: number;
  font: string;
  color: string;
  width: number;
  align?: Align;
  tracking?: number;
  /** A number. When it is too wide it is set smaller, never cut, so no amount loses digits. */
  figure?: boolean;
  role: MarkRole;
  row?: number;
  column?: number;
};

type Box = { x: number; y: number; width: number; height: number };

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
  page: number;
  section: MarkSection;
  lines: string[];
  marks: LayoutMark[];
  sectionPages: Map<SectionId, number>;
};

/** Helvetica is a standard PDF font. It draws printable ASCII and Latin-1 only. */
const UNDRAWABLE = /[^\x20-\x7E\xA0-\xFF]/gu;
const MIN_FIGURE_SIZE = 5;
/** Helvetica's ascender as a share of the font size. Keeps a smaller figure on its row's baseline. */
const ASCENT = 0.718;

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
    const marks: LayoutMark[] = [];
    const doc = new PDFDocument({
      size: [theme.page.width, theme.page.height],
      margin: theme.page.margin,
      compress: false,
      bufferPages: true,
      pdfVersion: "1.3",
      info: {
        Title: `${theme.documentTitle} ${report.reportDate}`,
        Author: "finops-analysis-bot",
        Subject: `${businessLabel(report.businessId)} ${report.reportDate}`,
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
      resolve({ pdf: Buffer.concat(chunks), lines, pageCount, marks });
    });
    const state: State = { doc, report, y: 0, page: 0, section: "cover", lines, marks, sectionPages: new Map() };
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

/** Draws one line of text. A character Helvetica cannot draw becomes "?". */
function paint(state: State, value: string, x: number, y: number, options: Paint): void {
  const { doc } = state;
  const saved = doc.y;
  const tracking = options.tracking ?? 0;
  const align = options.align ?? "left";
  const drawable = value.replace(UNDRAWABLE, "?");
  doc.font(options.font).fontSize(options.size).fillColor(options.color);
  const size = options.figure ? figureSize(doc, drawable, options.size, options.width, tracking) : options.size;
  const top = y + (options.size - size) * ASCENT;
  const text = fit(doc, drawable, options.width, tracking);
  doc.text(text, x, top, {
    width: options.width,
    height: size + 4,
    align,
    lineBreak: false,
    characterSpacing: tracking,
  });
  doc.y = saved;
  state.lines.push(text);
  state.marks.push({
    kind: "text",
    role: options.role,
    section: state.section,
    page: state.page,
    x,
    y: top,
    width: options.width,
    height: size + 4,
    color: options.color,
    row: options.row,
    column: options.column,
    value: text,
    font: options.font,
    size,
    align,
    tracking,
  });
}

/** The largest size, from `size` down, at which the figure fits. Leaves that size set on `doc`. */
function figureSize(doc: PDFKit.PDFDocument, value: string, size: number, width: number, tracking: number): number {
  let next = size;
  while (next > MIN_FIGURE_SIZE && doc.widthOfString(value, { characterSpacing: tracking }) > width) {
    next -= 0.5;
    doc.fontSize(next);
  }
  return next;
}

function fill(state: State, box: Box, color: string, role: MarkRole, row?: number): void {
  state.doc.rect(box.x, box.y, box.width, box.height).fill(color);
  state.marks.push({ kind: "rect", role, section: state.section, page: state.page, ...box, color, row });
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
  state.marks.push({
    kind: "text",
    role: "section_definition",
    section: state.section,
    page: state.page,
    x: LEFT,
    y: state.y,
    width: WIDTH,
    height: Math.ceil(height),
    color,
    value,
    font: theme.font.regular,
    size: 8,
    align: "left",
    tracking: 0,
  });
  state.y += Math.ceil(height);
}

function drawPageHeader(state: State, onCover: boolean): void {
  const { doc, report } = state;
  const section = state.section;
  state.section = "page";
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
    role: "page_title",
  });
  paint(state, `${report.reportDate} UTC  |  ${businessLabel(report.businessId)}`, LEFT + 200, 36, {
    size: 7.5,
    font: theme.font.regular,
    color: onCover ? theme.color.coverMuted : theme.color.muted,
    width: WIDTH - 200,
    align: "right",
    role: "page_meta",
  });
  if (!onCover) {
    fill(state, { x: LEFT, y: theme.header.ruleY, width: WIDTH, height: 0.75 }, theme.color.rule, "page_rule");
  }
  state.section = section;
}

function addContentPage(state: State): void {
  state.doc.addPage();
  state.page += 1;
  drawPageHeader(state, false);
  state.y = theme.page.contentTop;
}

function ensure(state: State, height: number): void {
  if (state.y + height > theme.page.bottomLimit) {
    addContentPage(state);
  }
}

function drawCover(state: State): void {
  const { report } = state;
  state.section = "cover";
  fill(
    state,
    { x: 0, y: 0, width: theme.page.width, height: theme.cover.bandHeight },
    theme.color.coverBand,
    "cover_band",
  );
  drawPageHeader(state, true);
  fill(state, { x: LEFT, y: 122, width: 28, height: 2 }, theme.color.white, "cover_rule");
  paint(state, theme.coverEyebrow, LEFT, 136, {
    size: 8,
    font: theme.font.bold,
    color: theme.color.coverMuted,
    width: WIDTH,
    tracking: 0.6,
    role: "cover_text",
  });
  paint(state, theme.coverTitle, LEFT, 150, {
    size: 32,
    font: theme.font.bold,
    color: theme.color.white,
    width: WIDTH,
    role: "cover_text",
  });
  paint(state, longUtcDate(report.reportDate), LEFT, 194, {
    size: 15,
    font: theme.font.regular,
    color: theme.color.white,
    width: WIDTH,
    role: "cover_text",
  });
  paint(state, "Reporting window 00:00 to 24:00 UTC", LEFT, 218, {
    size: 9,
    font: theme.font.regular,
    color: theme.color.coverMuted,
    width: WIDTH,
    role: "cover_text",
  });

  const facts: [string, string, number][] = [
    ["REPORT DATE", report.reportDate, 100],
    ["BUSINESS", businessLabel(report.businessId), 100],
    ["DATA SOURCE", sourceLabel(report.source), 100],
    ["WINDOW (UTC)", `${minuteLabel(report.windowStart)} to ${minuteLabel(report.windowEnd)}`, 199],
  ];
  let x = LEFT;
  for (const [index, [label, value, width]] of facts.entries()) {
    paint(state, label, x, 292, {
      size: 7,
      font: theme.font.bold,
      color: theme.color.muted,
      width: width - 8,
      tracking: 0.5,
      role: "cover_fact_label",
      row: index,
    });
    paint(state, value, x, 304, {
      size: 10,
      font: theme.font.bold,
      color: theme.color.ink,
      width: width - 8,
      role: "cover_fact_value",
      row: index,
    });
    x += width;
  }
  fill(state, { x: LEFT, y: 326, width: WIDTH, height: 0.75 }, theme.color.rule, "cover_rule");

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
    role: "cover_heading",
  });
  paint(state, note, LEFT, state.y + 18, {
    size: 8,
    font: theme.font.regular,
    color: theme.color.muted,
    width: WIDTH,
    role: "cover_note",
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
  state.page = 0;
  state.section = "cover";
  paint(state, "Contents", LEFT, 672, {
    size: 13,
    font: theme.font.bold,
    color: theme.color.ink,
    width: WIDTH,
    role: "contents_title",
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
      role: "contents_number",
      row: index,
    });
    paint(state, section.title, x + 20, y, {
      size: 9,
      font: theme.font.regular,
      color: theme.color.ink,
      width: columnWidth - 60,
      role: "contents_label",
      row: index,
    });
    paint(state, String(state.sectionPages.get(section.id) ?? 0), x + columnWidth - 36, y, {
      size: 9,
      font: theme.font.regular,
      color: theme.color.muted,
      width: 36,
      align: "right",
      role: "contents_page",
      row: index,
    });
    fill(state, { x, y: y + 13, width: columnWidth, height: 0.5 }, theme.color.rule, "contents_rule", index);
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
    role: "section_eyebrow",
  });
  state.y += 11;
  paint(state, title, LEFT, state.y, {
    size: 13,
    font: theme.font.bold,
    color: theme.color.ink,
    width: WIDTH,
    role: "section_title",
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
  style: Pick<Paint, "size" | "font" | "color" | "tracking" | "role" | "row">,
): void {
  let x = LEFT;
  columns.forEach((column, index) => {
    paint(state, values[index] ?? "", x + CELL_PAD, y, {
      ...style,
      width: column.width - CELL_PAD * 2,
      align: column.align,
      figure: column.align === "right",
      column: index,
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
  const head = (): void => {
    cells(
      state,
      columns,
      columns.map((column) => column.label.toUpperCase()),
      state.y + 6,
      { size: 7, font: theme.font.bold, color: theme.color.muted, tracking: 0.5, role: "table_head" },
    );
    state.y += HEAD_HEIGHT;
    fill(state, { x: LEFT, y: state.y - 0.75, width: WIDTH, height: 0.75 }, theme.color.ink, "table_head_rule");
  };
  ensure(state, HEAD_HEIGHT + ROW_HEIGHT);
  head();
  if (rows.length === 0) {
    paint(state, "No rows.", LEFT + CELL_PAD, state.y + 5, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.muted,
      width: WIDTH - CELL_PAD * 2,
      role: "table_empty",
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
  for (const [index, row] of rows.entries()) {
    nextRow();
    cells(state, columns, row, state.y + 5, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      role: "table_cell",
      row: index,
    });
    state.y += ROW_HEIGHT;
    fill(state, { x: LEFT, y: state.y - 0.5, width: WIDTH, height: 0.5 }, theme.color.rule, "table_row_rule", index);
  }
  if (total) {
    nextRow();
    fill(state, { x: LEFT, y: state.y, width: WIDTH, height: ROW_HEIGHT }, theme.color.band, "table_total_band");
    cells(state, columns, total, state.y + 5, {
      size: 8,
      font: theme.font.bold,
      color: theme.color.ink,
      role: "table_total",
    });
    state.y += ROW_HEIGHT;
  }
  state.y += 10;
}

function tiles(state: State, items: readonly Tile[], perRow: number, compact: boolean): void {
  const width = (WIDTH - TILE_GAP * (perRow - 1)) / perRow;
  const height = compact ? 48 : 62;
  const rowCount = Math.ceil(items.length / perRow);
  ensure(state, rowCount * (height + TILE_GAP));
  items.forEach((item, index) => {
    const x = LEFT + (index % perRow) * (width + TILE_GAP);
    const y = state.y + Math.floor(index / perRow) * (height + TILE_GAP);
    fill(state, { x, y, width, height }, theme.color.band, "tile_box", index);
    fill(
      state,
      { x, y, width, height: 2 },
      item.tone === "danger" ? theme.color.danger : theme.color.accent,
      "tile_accent",
      index,
    );
    paint(state, item.label, x + 10, y + (compact ? 9 : 11), {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: width - 20,
      role: "tile_label",
      row: index,
    });
    paint(state, item.value, x + 10, y + (compact ? 20 : 24), {
      size: compact ? 11 : 15,
      font: theme.font.bold,
      color: theme.color.ink,
      width: width - 20,
      figure: true,
      role: "tile_value",
      row: index,
    });
    paint(state, item.note, x + 10, y + (compact ? 35 : 45), {
      size: 7,
      font: theme.font.regular,
      color: theme.color.muted,
      width: width - 20,
      role: "tile_note",
      row: index,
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
    role: "bar_caption",
  });
  state.y += BAR_CAPTION;
  for (const [index, row] of rows.entries()) {
    ensure(state, BAR_ROW);
    const barWidth = row.cents <= 0 ? 0 : Math.max(1, Math.round((row.cents / max) * trackWidth));
    paint(state, row.key, LEFT + CELL_PAD, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: 128,
      role: "bar_label",
      row: index,
    });
    fill(state, { x: trackX, y: state.y + 0.5, width: trackWidth, height: 7 }, theme.color.band, "bar_track", index);
    if (barWidth > 0) {
      fill(
        state,
        { x: trackX, y: state.y + 0.5, width: barWidth, height: 7 },
        row.color ?? theme.color.accent,
        "bar",
        index,
      );
    }
    paint(state, formatUsd(row.cents), trackX + trackWidth + 8, state.y, {
      size: 8,
      font: theme.font.regular,
      color: theme.color.ink,
      width: WIDTH - 140 - trackWidth - 8 - CELL_PAD,
      align: "right",
      figure: true,
      role: "bar_value",
      row: index,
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
  state.section = id;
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
    { size: 8, font: theme.font.bold, color: theme.color.ink, width: WIDTH, role: "note" },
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
  const left = `${businessLabel(report.businessId)}  |  ${report.reportDate} UTC  |  Source: ${sourceLabel(report.source)}`;
  state.section = "page";
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(index);
    state.page = index;
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    fill(state, { x: LEFT, y: theme.footer.ruleY, width: WIDTH, height: 0.75 }, theme.color.rule, "footer_rule");
    paint(state, left, LEFT, theme.footer.textY, {
      size: 7.5,
      font: theme.font.regular,
      color: theme.color.muted,
      width: WIDTH - 100,
      role: "footer_source",
    });
    paint(state, `Page ${index + 1} of ${range.count}`, LEFT + WIDTH - 90, theme.footer.textY, {
      size: 7.5,
      font: theme.font.regular,
      color: theme.color.muted,
      width: 90,
      align: "right",
      role: "footer_page",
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
