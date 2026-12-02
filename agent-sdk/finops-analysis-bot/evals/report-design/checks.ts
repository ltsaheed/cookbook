import PDFDocument from "pdfkit";

import { utcDayWindow } from "../../bot/lib/dates.js";
import { renderHighlights } from "../../bot/lib/highlights.js";
import { computeReport, type DailyReport } from "../../bot/lib/metrics.js";
import { renderPdf, type LayoutMark, type RectMark, type TextMark } from "../../bot/lib/pdf.js";
import { bySessionId, byTurnId, parseSession, parseTurn } from "../../bot/lib/rows.js";
import { theme, type SectionId } from "../../bot/lib/theme.js";
import {
  BUSINESS_ID,
  BUSINESS_LABEL,
  DEFAULT_DAY,
  type CaseGroup,
  type DesignCase,
  type RenderCase,
  type ReportDay,
} from "./cases.js";
import { rects, texts, viewOf, type BlockView, type ReportView, type SectionView } from "./layout.js";
import { average, count, countOf, expectedFor, share, usd, type Expected, type Line, type Ranked } from "./oracle.js";
import { readPdf, type PdfPage } from "./pdf-reader.js";

type ColumnSpec = {
  label: string;
  /** Numbers are right-aligned. Names and ids are left-aligned. */
  numeric?: true;
};

type SectionSpec = {
  id: SectionId;
  title: string;
  columns: readonly ColumnSpec[];
  /** The line above the bar chart. */
  caption: string;
};

const number = (label: string): ColumnSpec => ({ label, numeric: true });
const moneyColumns = (key: string): ColumnSpec[] => [{ label: key }, number("Count"), number("Cost"), number("Share")];

/**
 * The design contract: section order, titles, table columns, and chart
 * captions. It is written out here, not read from theme.ts or pdf.ts, so a
 * renamed section or a changed column fails an eval instead of passing
 * unnoticed.
 */
export const contract: readonly SectionSpec[] = [
  {
    id: "model_spend",
    title: "Breakdown of model spend",
    columns: [
      { label: "Model" },
      number("Turns"),
      number("Input tokens"),
      number("Output tokens"),
      number("Cost"),
      number("Share"),
    ],
    caption: "Cost by model",
  },
  {
    id: "cost_per_category",
    title: "Cost per category",
    columns: moneyColumns("Category"),
    caption: "Cost by category",
  },
  { id: "cost_per_feature", title: "Cost per feature", columns: moneyColumns("Feature"), caption: "Cost by feature" },
  { id: "cost_per_bugfix", title: "Cost per bugfix", columns: moneyColumns("Bugfix"), caption: "Cost by bugfix" },
  { id: "breakdown_by_team", title: "Breakdown by team", columns: moneyColumns("Team"), caption: "Cost by team" },
  {
    id: "expenditure_on_failures",
    title: "Expenditure on failures",
    columns: [{ label: "Turn" }, { label: "Model" }, { label: "Team" }, { label: "Ticket" }, number("Cost")],
    caption: "Turn spend by outcome",
  },
  {
    id: "tool_calls",
    title: "Tool calls spending breakdown",
    columns: moneyColumns("Tool"),
    caption: "Cost by tool",
  },
  {
    id: "ticket_in_progress_to_failure",
    title: "Ticket in-progress to failure cost",
    columns: [{ label: "Ticket" }, number("Turns"), number("Cost")],
    caption: "Cost by ticket",
  },
];

const coverContract = {
  title: (day: ReportDay): string[] => [
    "DAILY REPORT",
    "Grok Build FinOps",
    day.written,
    "Reporting window 00:00 to 24:00 UTC",
  ],
  factLabels: ["REPORT DATE", "BUSINESS", "DATA SOURCE", "WINDOW (UTC)"],
  factValues: (day: ReportDay): string[] => [day.date, BUSINESS_LABEL, "Sample data", day.window],
  headings: ["Results for the day", "Where the spend went"],
  columns: [{ label: "Dimension" }, { label: "Leader" }, number("Turns"), number("Cost"), number("Share")],
} as const;

const PAGE_TITLE = "Grok Build FinOps Daily Report";

/** The largest amount in a chart fills its track. Every other bar is in proportion. */
export const FULL_BAR = 259;

/** A chart with this many bars or fewer fits on one page, so it must not be split. */
const MAX_BARS_ON_A_PAGE = 50;

const UNDRAWABLE = /[^\x20-\x7E\xA0-\xFF]/gu;
const SLACK = 0.01;
const RIGHT_EDGE = theme.page.width - theme.page.margin;

export type AreaResult = {
  /** A section id, or a check that spans the report. */
  area: string;
  /** One line per thing that is wrong. Empty means the area passed. */
  findings: string[];
};

export type CaseResult = {
  id: string;
  group: CaseGroup;
  areas: AreaResult[];
  metrics: Record<string, number>;
};

/** Breaks a report on purpose, to prove a check notices. Used by tests only. */
export type Tamper = {
  report?: (report: DailyReport) => DailyReport;
  marks?: (marks: LayoutMark[]) => LayoutMark[];
  pdf?: (pages: PdfPage[]) => PdfPage[];
};

type Tone = "accent" | "danger";

type TileExpectation = { label: string; value: string; note: string; tone: Tone };

type BarExpectation = { label: string; cents: number; tone: Tone };

type TableExpectation = {
  columns: readonly ColumnSpec[];
  rows: string[][];
  /** Empty when the table has no total row. */
  total: string[];
  /** Columns that hold names or ids. These may be cut to fit their column. */
  labelColumns: number[];
  /** What the Share column must add up to, in cents. Null when the table has no Share column. */
  shareOf: number | null;
};

type SectionExpectation = {
  table: TableExpectation;
  bars: BarExpectation[];
  tiles: TileExpectation[];
  notes: string[];
};

type Box = { x: number; y: number; width: number; height: number };

const ruler = new PDFDocument({ autoFirstPage: false });

function drawnWidth(mark: TextMark): number {
  return ruler.font(mark.font).fontSize(mark.size).widthOfString(mark.value, { characterSpacing: mark.tracking });
}

/** The area the glyphs cover, which is narrower than the box the text was given. */
function inkBox(mark: TextMark): Box {
  if (mark.role === "section_definition") {
    const height = ruler.font(mark.font).fontSize(mark.size).heightOfString(mark.value, { width: mark.width });
    return { x: mark.x, y: mark.y, width: mark.width, height };
  }
  const width = drawnWidth(mark);
  const x = mark.align === "right" ? mark.x + mark.width - width : mark.x;
  return { x, y: mark.y, width, height: mark.size };
}

function overlaps(left: Box, right: Box): boolean {
  return (
    left.x + left.width > right.x + SLACK &&
    right.x + right.width > left.x + SLACK &&
    left.y + left.height > right.y + SLACK &&
    right.y + right.height > left.y + SLACK
  );
}

function inside(inner: Box, outer: Box): boolean {
  return (
    inner.x >= outer.x - SLACK &&
    inner.x + inner.width <= outer.x + outer.width + SLACK &&
    inner.y >= outer.y - SLACK &&
    inner.y + inner.height <= outer.y + outer.height + SLACK
  );
}

/** True when `printed` is `full`, or `full` cut short and ended with "...". */
export function sameLabel(printed: string, full: string): boolean {
  const drawable = full.replace(UNDRAWABLE, "?");
  if (printed === drawable) {
    return true;
  }
  const kept = printed.slice(0, -3);
  return printed.endsWith("...") && kept.length < drawable.length && drawable.startsWith(kept);
}

function sum(lines: readonly Line[], pick: (line: Line) => number): number {
  return lines.reduce((total, line) => total + pick(line), 0);
}

function moneySection(lines: readonly Line[], key: string, tone: Tone = "accent"): SectionExpectation {
  const whole = sum(lines, (line) => line.cents);
  return {
    table: {
      columns: moneyColumns(key),
      rows: lines.map((line) => [line.key, count(line.count), usd(line.cents), share(line.cents, whole)]),
      total:
        lines.length > 0 ? ["Total", count(sum(lines, (line) => line.count)), usd(whole), share(whole, whole)] : [],
      labelColumns: [0],
      shareOf: whole,
    },
    bars: lines.map((line) => ({ label: line.key, cents: line.cents, tone })),
    tiles: [],
    notes: [],
  };
}

function highest(row: Ranked | null): string {
  return usd(row?.cents ?? 0);
}

function failureNote(expected: Expected): string {
  return `${share(expected.failureSpend, expected.turnSpend)} of turn spend, ${countOf(expected.failures.length, "turn")}`;
}

function expectationFor(spec: SectionSpec, expected: Expected): SectionExpectation {
  const key = spec.columns[0]?.label ?? "";
  switch (spec.id) {
    case "model_spend":
      return {
        table: {
          columns: spec.columns,
          rows: expected.models.map((line) => [
            line.key,
            count(line.count),
            count(line.input),
            count(line.output),
            usd(line.cents),
            share(line.cents, expected.turnSpend),
          ]),
          total:
            expected.models.length > 0
              ? [
                  "Total",
                  count(expected.turnCount),
                  count(expected.models.reduce((total, line) => total + line.input, 0)),
                  count(expected.models.reduce((total, line) => total + line.output, 0)),
                  usd(expected.turnSpend),
                  share(expected.turnSpend, expected.turnSpend),
                ]
              : [],
          labelColumns: [0],
          shareOf: expected.turnSpend,
        },
        bars: expected.models.map((line) => ({ label: line.key, cents: line.cents, tone: "accent" })),
        tiles: [
          {
            label: "Avg cost per turn",
            value: average(expected.turnSpend, expected.turnCount),
            note: countOf(expected.turnCount, "turn"),
            tone: "accent",
          },
          {
            label: "Highest spending turn",
            value: highest(expected.highestTurn),
            note: expected.highestTurn?.id ?? "none",
            tone: "accent",
          },
          {
            label: "Avg cost per session",
            value: average(expected.sessionSpend, expected.sessionCount),
            note: countOf(expected.sessionCount, "session"),
            tone: "accent",
          },
          {
            label: "Highest spending session",
            value: highest(expected.highestSession),
            note: expected.highestSession?.id ?? "none",
            tone: "accent",
          },
        ],
        notes: [],
      };
    case "cost_per_category":
      return moneySection(expected.categories, key);
    case "cost_per_feature":
      return moneySection(expected.features, key);
    case "cost_per_bugfix":
      return moneySection(expected.bugfixes, key);
    case "breakdown_by_team":
      return moneySection(expected.teams, key);
    case "expenditure_on_failures": {
      const successSpend = expected.turnSpend - expected.failureSpend;
      return {
        table: {
          columns: spec.columns,
          rows: expected.failures.map((line) => [line.id, line.model, line.team, line.ticket, usd(line.cents)]),
          total: expected.failures.length > 0 ? ["Total", "", "", "", usd(expected.failureSpend)] : [],
          labelColumns: [0, 1, 2, 3],
          shareOf: null,
        },
        bars: [
          { label: "success", cents: successSpend, tone: "accent" },
          { label: "failure", cents: expected.failureSpend, tone: "danger" },
        ],
        tiles: [
          {
            label: "Turn failure spend",
            value: usd(expected.failureSpend),
            note: failureNote(expected),
            tone: "danger",
          },
          {
            label: "Successful turn spend",
            value: usd(successSpend),
            note: countOf(expected.turnCount - expected.failures.length, "turn"),
            tone: "accent",
          },
          {
            label: "Session failure spend",
            value: usd(expected.failureSessionSpend),
            note: `${countOf(expected.failureSessionCount, "session")}, not added to the turn total`,
            tone: "danger",
          },
        ],
        notes: [],
      };
    }
    case "tool_calls":
      return moneySection(expected.tools, key);
    case "ticket_in_progress_to_failure":
      return {
        table: {
          columns: spec.columns,
          rows: expected.tickets.map((line) => [line.key, count(line.count), usd(line.cents)]),
          total:
            expected.tickets.length > 0
              ? ["Total", count(sum(expected.tickets, (line) => line.count)), usd(expected.ticketSpend)]
              : [],
          labelColumns: [0],
          shareOf: null,
        },
        bars: expected.tickets.map((line) => ({ label: line.key, cents: line.cents, tone: "danger" })),
        tiles: [],
        notes: [`${countOf(expected.tickets.length, "ticket")}, ${usd(expected.ticketSpend)} in total.`],
      };
    default: {
      const neverId: never = spec.id;
      throw new Error(`No expectation for section ${String(neverId)}`);
    }
  }
}

function checkTable(view: BlockView, want: TableExpectation): string[] {
  const findings: string[] = [];
  const names = want.columns.map((column) => column.label);
  const printed = view.headers.map((head) => head.value).join(" | ");
  const wanted = names.map((name) => name.toUpperCase()).join(" | ");
  if (printed !== wanted) {
    findings.push(`table columns are ${printed || "missing"}, expected ${wanted}`);
  }
  if (want.rows.length === 0) {
    if (!view.empty) findings.push("the table has no rows but did not say so");
    if (view.rows.length > 0) findings.push(`the table printed ${view.rows.length} rows, expected none`);
    if (view.total.length > 0) findings.push("an empty table printed a total row");
    return findings;
  }
  if (view.empty) findings.push("the table says it has no rows beside its rows");
  if (view.rows.length !== want.rows.length) {
    findings.push(`the table printed ${view.rows.length} rows, expected ${want.rows.length}`);
  }
  want.rows.forEach((row, rowIndex) => {
    row.forEach((cell, column) => {
      const shown = view.rows[rowIndex]?.[column] ?? "";
      const same = want.labelColumns.includes(column) ? sameLabel(shown, cell) : shown === cell;
      if (!same) {
        findings.push(`row ${rowIndex + 1} ${names[column]} printed "${shown}", expected "${cell}"`);
      }
    });
  });
  if (view.total.join(" | ") !== want.total.join(" | ")) {
    findings.push(`total row printed "${view.total.join(" | ")}", expected "${want.total.join(" | ")}"`);
  }
  if (want.total.length > 0) {
    const band = rects(view.marks, "table_total_band");
    const first = texts(view.marks, "table_total")[0];
    if (band.length !== 1 || !first || band[0]?.page !== first.page || !inside(inkBox(first), band[0])) {
      findings.push("the total row is not set on its shaded band");
    }
  }
  if (want.shareOf !== null) {
    const shares = view.rows.map((row) => Number.parseFloat(row.at(-1) ?? ""));
    const printedSum = shares.reduce((total, value) => total + value, 0);
    const target = want.shareOf === 0 ? 0 : 100;
    if (shares.some((value) => Number.isNaN(value) || value < 0 || value > 100)) {
      findings.push("a share is outside 0% to 100%");
    } else if (Math.abs(printedSum - target) > shares.length * 0.05 + SLACK) {
      findings.push(`shares sum to ${printedSum.toFixed(1)}%, expected ${target}% within rounding`);
    }
  }
  return findings;
}

/** Cells line up under their header, numbers are right-aligned, and columns do not run into each other. */
function checkColumns(view: BlockView, columns: readonly ColumnSpec[]): string[] {
  const findings: string[] = [];
  const heads = view.headers;
  heads.forEach((head, column) => {
    const next = heads[column + 1];
    if (next && head.x + head.width > next.x + SLACK) {
      findings.push(`column ${head.value} runs into column ${next.value}`);
    }
  });
  const cells = [
    ...texts(view.marks, "table_head"),
    ...texts(view.marks, "table_cell"),
    ...texts(view.marks, "table_total"),
  ];
  for (const cell of cells) {
    const column = cell.column ?? 0;
    const head = heads[column];
    if (!head || Math.abs(cell.x - head.x) > SLACK || Math.abs(cell.width - head.width) > SLACK) {
      findings.push(`"${cell.value}" is not aligned under its column header`);
      continue;
    }
    const align = columns[column]?.numeric ? "right" : "left";
    if (cell.align !== align) {
      findings.push(`"${cell.value}" in column ${head.value} is ${cell.align}-aligned, expected ${align}`);
    }
  }
  return findings;
}

function checkBars(view: BlockView, caption: string, want: readonly BarExpectation[]): string[] {
  const findings: string[] = [];
  const stray = rects(view.marks, "bar").length - view.bars.filter((bar) => bar.bar).length;
  if (stray !== 0) findings.push("a bar was drawn without a label and a value");
  if (view.bars.length !== want.length) {
    findings.push(`the chart has ${view.bars.length} bars, expected ${want.length}`);
    return findings;
  }
  const wantedCaption = want.length === 0 ? "" : caption.toUpperCase();
  if (view.caption !== wantedCaption) {
    findings.push(`chart caption is "${view.caption}", expected "${wantedCaption}"`);
  }
  const max = Math.max(0, ...want.map((bar) => bar.cents));
  want.forEach((wanted, index) => {
    const row = view.bars[index];
    if (!row) return;
    const name = `bar ${index + 1} (${wanted.label.slice(0, 24)})`;
    if (!sameLabel(row.label.value, wanted.label)) {
      findings.push(`${name} is labelled "${row.label.value}"`);
    }
    if (row.value.value !== usd(wanted.cents)) {
      findings.push(`${name} shows ${row.value.value}, expected ${usd(wanted.cents)}`);
    }
    const track = row.track;
    if (!track || track.width !== FULL_BAR || track.color !== theme.color.band) {
      findings.push(`${name} has no full-width track behind it`);
      return;
    }
    if (track.page !== row.label.page || row.value.page !== row.label.page) {
      findings.push(`${name} is split across pages`);
    }
    if (Math.abs(track.y - row.label.y) > 1 || Math.abs(row.value.y - row.label.y) > row.label.size / 2) {
      findings.push(`${name} is not on the same line as its label and value`);
    }
    if (row.label.x + row.label.width > track.x + SLACK || track.x + track.width > row.value.x + SLACK) {
      findings.push(`${name} overlaps its label or value`);
    }
    const width = row.bar?.width ?? 0;
    if (wanted.cents === 0) {
      if (width !== 0) findings.push(`${name} is ${width}pt wide for a zero amount`);
      return;
    }
    if (!row.bar || width < 1) {
      findings.push(`${name} has no visible bar for ${usd(wanted.cents)}`);
      return;
    }
    const ideal = Math.max(1, (wanted.cents / max) * FULL_BAR);
    if (Math.abs(width - ideal) > 0.5 + SLACK) {
      findings.push(`${name} is ${width}pt wide, expected ${ideal.toFixed(1)}pt of ${FULL_BAR}pt`);
    }
    if (row.bar.color !== theme.color[wanted.tone]) {
      findings.push(`${name} is ${row.bar.color}, expected the ${wanted.tone} colour ${theme.color[wanted.tone]}`);
    }
    if (
      row.bar.x !== track.x ||
      row.bar.y !== track.y ||
      row.bar.height !== track.height ||
      row.bar.page !== track.page
    ) {
      findings.push(`${name} does not sit on its track`);
    }
  });
  return findings;
}

function checkTiles(view: BlockView, want: readonly TileExpectation[]): string[] {
  const findings: string[] = [];
  if (view.tiles.length !== want.length) {
    findings.push(`${view.tiles.length} tiles drawn, expected ${want.length}`);
    return findings;
  }
  want.forEach((wanted, index) => {
    const tile = view.tiles[index];
    if (!tile) return;
    if (tile.label.value !== wanted.label) {
      findings.push(`tile ${index + 1} is labelled "${tile.label.value}", expected "${wanted.label}"`);
    }
    // A figure is never cut: "$12,345,67..." would read as a smaller amount.
    if (tile.value.value !== wanted.value) {
      findings.push(`${wanted.label} shows ${tile.value.value}, expected ${wanted.value}`);
    }
    if (!sameLabel(tile.note.value, wanted.note)) {
      findings.push(`${wanted.label} note is "${tile.note.value}", expected "${wanted.note}"`);
    }
    if (tile.accent?.color !== theme.color[wanted.tone]) {
      findings.push(`${wanted.label} is marked ${tile.accent?.color ?? "nothing"}, expected the ${wanted.tone} colour`);
    }
    const box = tile.box;
    if (
      !box ||
      [tile.label, tile.value, tile.note].some((mark) => mark.page !== box.page || !inside(inkBox(mark), box))
    ) {
      findings.push(`${wanted.label} text is not inside its tile`);
    }
  });
  return findings;
}

function checkSection(view: SectionView | undefined, spec: SectionSpec, index: number, expected: Expected): string[] {
  if (!view) {
    return ["the section was not drawn"];
  }
  const want = expectationFor(spec, expected);
  const findings: string[] = [];
  const eyebrow = `SECTION ${String(index + 1).padStart(2, "0")}`;
  if (view.eyebrow !== eyebrow) findings.push(`section is numbered "${view.eyebrow}", expected "${eyebrow}"`);
  if (view.title !== spec.title) findings.push(`title is "${view.title}", expected "${spec.title}"`);
  if (view.definition.trim() === "") findings.push("the section has no definition line");
  findings.push(
    ...checkTiles(view, want.tiles),
    ...checkTable(view, want.table),
    ...checkColumns(view, want.table.columns),
    ...checkBars(view, spec.caption, want.bars),
  );
  if (view.notes.join(" | ") !== want.notes.join(" | ")) {
    findings.push(`summary line is "${view.notes.join(" | ")}", expected "${want.notes.join(" | ")}"`);
  }
  return findings;
}

function leaderNote(row: Ranked | null): string {
  return row ? `${row.id}, ${row.model}` : "none";
}

/** Page 1 leads with the day's results, the top spenders, and where each section is. */
function checkCover(view: ReportView, expected: Expected, day: ReportDay): string[] {
  const { cover } = view;
  const findings: string[] = [];
  const listed = (role: Parameters<typeof texts>[1]): string =>
    texts(cover.marks, role)
      .map((mark) => mark.value)
      .join(" | ");
  const same = (name: string, got: string, want: readonly string[]): void => {
    if (got !== want.join(" | ")) findings.push(`${name} reads "${got}", expected "${want.join(" | ")}"`);
  };
  if (cover.marks.some((mark) => mark.page !== 0)) findings.push("part of the cover is not on page 1");
  const band = rects(cover.marks, "cover_band")[0];
  if (!band || band.x !== 0 || band.y !== 0 || band.width !== theme.page.width) {
    findings.push("the cover band does not span the top of page 1");
  }
  same("cover title block", listed("cover_text"), coverContract.title(day));
  same("cover fact labels", listed("cover_fact_label"), coverContract.factLabels);
  same("cover facts", listed("cover_fact_value"), coverContract.factValues(day));
  same("cover headings", listed("cover_heading"), coverContract.headings);
  const note = texts(cover.marks, "cover_note")[0]?.value ?? "";
  for (const part of [countOf(expected.turnCount, "turn run"), countOf(expected.sessionCount, "session run")]) {
    if (!note.includes(part)) findings.push(`cover results note "${note}" is missing "${part}"`);
  }
  findings.push(
    ...checkTiles(cover, [
      {
        label: "Turn spend",
        value: usd(expected.turnSpend),
        note: countOf(expected.turnCount, "turn"),
        tone: "accent",
      },
      {
        label: "Session spend",
        value: usd(expected.sessionSpend),
        note: countOf(expected.sessionCount, "session"),
        tone: "accent",
      },
      {
        label: "Avg cost per turn",
        value: average(expected.turnSpend, expected.turnCount),
        note: "Turn spend / turns",
        tone: "accent",
      },
      {
        label: "Avg cost per session",
        value: average(expected.sessionSpend, expected.sessionCount),
        note: "Session spend / sessions",
        tone: "accent",
      },
      { label: "Failure spend", value: usd(expected.failureSpend), note: failureNote(expected), tone: "danger" },
      {
        label: "In-progress to failure",
        value: usd(expected.ticketSpend),
        note: countOf(expected.tickets.length, "ticket"),
        tone: "danger",
      },
      {
        label: "Highest spending turn",
        value: highest(expected.highestTurn),
        note: leaderNote(expected.highestTurn),
        tone: "accent",
      },
      {
        label: "Highest spending session",
        value: highest(expected.highestSession),
        note: leaderNote(expected.highestSession),
        tone: "accent",
      },
    ]),
  );
  const leaders: [string, Line | undefined][] = [
    ["Model", expected.models[0]],
    ["Category", expected.categories[0]],
    ["Team", expected.teams[0]],
  ];
  const table: TableExpectation = {
    columns: coverContract.columns,
    rows: leaders.flatMap(([dimension, line]) =>
      line ? [[dimension, line.key, count(line.count), usd(line.cents), share(line.cents, expected.turnSpend)]] : [],
    ),
    total: [],
    labelColumns: [1],
    shareOf: null,
  };
  findings.push(...checkTable(cover, table), ...checkColumns(cover, table.columns));
  if (cover.bars.length > 0 || rects(cover.marks, "bar").length > 0) findings.push("the cover drew a bar chart");
  same("contents heading", listed("contents_title"), ["Contents"]);
  if (cover.contents.length !== contract.length) {
    findings.push(`contents list ${cover.contents.length} sections, expected ${contract.length}`);
  }
  contract.forEach((spec, index) => {
    const line = cover.contents[index];
    const section = view.sections.find((item) => item.id === spec.id);
    const page = texts(section?.marks ?? [], "section_title")[0]?.page;
    const want = [String(index + 1).padStart(2, "0"), spec.title, page === undefined ? "" : String(page + 1)];
    const got = [line?.number ?? "", line?.title ?? "", line?.page ?? ""];
    if (got.join(" | ") !== want.join(" | ")) {
      findings.push(`contents line ${index + 1} reads "${got.join(" | ")}", expected "${want.join(" | ")}"`);
    }
  });
  return findings;
}

function checkStructure(view: ReportView): string[] {
  const findings: string[] = [];
  const drawn = view.sections.map((item) => item.id).join(", ");
  const wanted = contract.map((item) => item.id).join(", ");
  if (drawn !== wanted) findings.push(`sections are ${drawn || "missing"}, expected ${wanted}`);
  for (const item of view.sections) {
    const parts = (["section_eyebrow", "section_title", "section_definition"] as const).map(
      (role) => texts(item.marks, role).length,
    );
    if (parts.some((value) => value !== 1)) {
      findings.push(`${item.id} drew ${parts.join(", ")} numbers, titles, and definitions, expected one of each`);
    }
    if (item.headerRows === 0) findings.push(`${item.id} has no table`);
  }
  const firstSection = view.marks.find((mark) => mark.section !== "cover" && mark.section !== "page");
  if (firstSection && firstSection.page === 0) findings.push("a section starts on the cover page");
  return findings;
}

function checkGeometry(view: ReportView): string[] {
  const findings: string[] = [];
  for (const mark of view.marks) {
    const name = mark.kind === "text" ? `"${mark.value.slice(0, 40)}"` : mark.role;
    const where = `${name} on page ${mark.page + 1}`;
    if (
      mark.role !== "cover_band" &&
      (mark.x < theme.page.margin - SLACK || mark.x + mark.width > RIGHT_EDGE + SLACK)
    ) {
      findings.push(`${where} is outside the side margins`);
    }
    const bottom = mark.y + mark.height;
    if (mark.section === "page") {
      if (mark.y < 0 || bottom > theme.page.height + SLACK) findings.push(`${where} is off the page`);
    } else if (mark.section === "cover") {
      if (mark.y < 0 || bottom > theme.footer.ruleY + SLACK) findings.push(`${where} runs into the footer`);
    } else {
      if (mark.y < theme.page.contentTop - SLACK) findings.push(`${where} runs into the page header`);
      if (bottom > theme.page.bottomLimit + SLACK) findings.push(`${where} is below the page's bottom limit`);
    }
    if (mark.kind !== "text") continue;
    const ink = inkBox(mark);
    if (ink.width > mark.width + SLACK || (mark.role === "section_definition" && ink.height > mark.height + SLACK)) {
      findings.push(`${where} overflows its ${mark.width}pt by ${mark.height}pt box`);
    }
  }
  for (let page = 0; page < view.pages; page += 1) {
    const onPage = view.marks.filter((mark) => mark.page === page);
    const ink = onPage.flatMap((mark) => {
      if (mark.kind === "text") return [{ name: `"${mark.value.slice(0, 40)}"`, box: inkBox(mark) }];
      return mark.role === "bar" ? [{ name: "a bar", box: mark }] : [];
    });
    ink.forEach((left, index) => {
      for (const right of ink.slice(index + 1)) {
        if (overlaps(left.box, right.box)) {
          findings.push(`${left.name} overlaps ${right.name} on page ${page + 1}`);
        }
      }
    });
  }
  return findings;
}

/** A table that crosses a page repeats its header row, and a chart that fits on a page stays on one. */
function checkFlow(name: string, view: BlockView): string[] {
  const findings: string[] = [];
  let headerPage = -1;
  for (const mark of view.marks) {
    if (mark.role === "table_head_rule") headerPage = mark.page;
    const inTable = mark.role === "table_cell" || mark.role === "table_total" || mark.role === "table_empty";
    if (inTable && mark.page !== headerPage) {
      findings.push(`${name} table continues on page ${mark.page + 1} without its header row`);
      break;
    }
  }
  const caption = texts(view.marks, "bar_caption")[0];
  const first = view.bars[0];
  if (caption && first && first.label.page !== caption.page) {
    findings.push(`${name} chart caption is alone at the foot of page ${caption.page + 1}`);
  }
  if (caption && view.bars.length <= MAX_BARS_ON_A_PAGE && view.bars.some((bar) => bar.label.page !== caption.page)) {
    findings.push(`${name} chart is split across pages though it fits on one`);
  }
  return findings;
}

function checkPagination(view: ReportView, pdfPages: readonly PdfPage[], day: ReportDay): string[] {
  const findings: string[] = [];
  const logo = pdfPages[0]?.outlines ?? 0;
  for (let page = 0; page < view.pages; page += 1) {
    const onPage = view.marks.filter((mark) => mark.page === page && mark.section === "page");
    const only = (role: Parameters<typeof texts>[1]): string => {
      const found = texts(onPage, role);
      if (found.length !== 1) findings.push(`page ${page + 1} has ${found.length} ${role} lines, expected 1`);
      return found[0]?.value ?? "";
    };
    const title = only("page_title");
    if (title !== PAGE_TITLE) findings.push(`page ${page + 1} header reads "${title}", expected "${PAGE_TITLE}"`);
    // The business is printed by name. Its id is a filter value and is never shown.
    const meta = only("page_meta");
    const wantedMeta = `${day.date} UTC  |  ${BUSINESS_LABEL}`;
    if (meta !== wantedMeta) findings.push(`page ${page + 1} header reads "${meta}", expected "${wantedMeta}"`);
    const source = only("footer_source");
    const wantedSource = `${BUSINESS_LABEL}  |  ${day.date} UTC  |  Source: Sample data`;
    if (source !== wantedSource) {
      findings.push(`page ${page + 1} footer reads "${source}", expected "${wantedSource}"`);
    }
    const number = only("footer_page");
    if (number !== `Page ${page + 1} of ${view.pages}`) {
      findings.push(`page ${page + 1} footer reads "${number}", expected "Page ${page + 1} of ${view.pages}"`);
    }
    if (rects(onPage, "footer_rule").length !== 1) findings.push(`page ${page + 1} has no footer rule`);
    if (rects(onPage, "page_rule").length !== (page === 0 ? 0 : 1)) {
      findings.push(`page ${page + 1} has the wrong header rule: the cover has none, every other page has one`);
    }
    const outlines = pdfPages[page]?.outlines ?? 0;
    if (outlines === 0 || outlines !== logo) findings.push(`page ${page + 1} does not carry the logo`);
  }
  findings.push(...checkFlow("cover", view.cover));
  for (const item of view.sections) {
    const title = texts(item.marks, "section_title")[0];
    const definition = item.marks.findIndex((mark) => mark.role === "section_definition");
    const opening = [...item.marks.slice(0, definition + 1), item.marks[definition + 1]];
    if (title && opening.some((mark) => mark && mark.page !== title.page)) {
      findings.push(`${item.id} heading on page ${title.page + 1} is split from its first block`);
    }
    findings.push(...checkFlow(item.id, item));
  }
  return findings;
}

function squash(parts: readonly string[]): string {
  return parts.join("").replace(/\s+/g, "");
}

/** The marks are the renderer's own account. This confirms the file agrees with it. */
function checkArtifact(first: Buffer, second: Buffer, view: ReportView, pages: readonly PdfPage[]): string[] {
  const findings: string[] = [];
  const source = first.toString("latin1");
  if (!source.startsWith("%PDF-") || !source.trimEnd().endsWith("%%EOF"))
    findings.push("the output is not a complete PDF");
  if (!first.equals(second)) findings.push("two renders of the same rows produced different bytes");
  if (pages.length !== view.pages) {
    findings.push(`the PDF has ${pages.length} pages, the marks describe ${view.pages}`);
    return findings;
  }
  pages.forEach((page, index) => {
    const marks = view.marks.filter((mark) => mark.page === index);
    const drawn = marks.filter((mark): mark is RectMark => mark.kind === "rect");
    const same =
      drawn.length === page.rects.length &&
      drawn.every((mark, at) => {
        const rect = page.rects[at];
        return (
          rect !== undefined &&
          rect.color === mark.color.toUpperCase() &&
          [rect.x - mark.x, rect.y - mark.y, rect.width - mark.width, rect.height - mark.height].every(
            (gap) => Math.abs(gap) < SLACK,
          )
        );
      });
    if (!same) findings.push(`page ${index + 1}: the rectangles in the PDF differ from the marks`);
    const written = squash(marks.flatMap((mark) => (mark.kind === "text" ? [mark.value] : [])));
    if (written !== squash(page.text)) findings.push(`page ${index + 1}: the text in the PDF differs from the marks`);
  });
  return findings;
}

/** The Slack message must carry the same day, business name, and figures as the PDF. */
function checkHighlights(highlights: string, expected: Expected, day: ReportDay): string[] {
  const topTeam = expected.teams[0];
  const figures = [
    `FinOps daily · ${day.date} UTC · ${BUSINESS_LABEL}\n`,
    `Turns ${expected.turnCount}`,
    `sessions ${expected.sessionCount}`,
    `Turn spend ${usd(expected.turnSpend)}`,
    `avg turn ${average(expected.turnSpend, expected.turnCount)}`,
    `avg session ${average(expected.sessionSpend, expected.sessionCount)}`,
    `${expected.highestTurn?.id ?? "none"} ${highest(expected.highestTurn)} (${expected.highestTurn?.model ?? "none"})`,
    `${expected.highestSession?.id ?? "none"} ${highest(expected.highestSession)}`,
    `${usd(expected.failureSpend)} (${share(expected.failureSpend, expected.turnSpend)} of turn spend)`,
    `${topTeam?.key ?? "none"} ${usd(topTeam?.cents ?? 0)}`,
    `${usd(expected.ticketSpend)} across ${expected.tickets.length} tickets`,
  ];
  return figures
    .filter((figure) => !highlights.includes(figure))
    .map((figure) => `highlights are missing "${figure.trimEnd()}"`);
}

function checkScenario(designCase: RenderCase, view: ReportView): string[] {
  const findings: string[] = [];
  const empty = view.sections.filter((item) => item.empty).map((item) => item.id);
  const wanted = contract.map((item) => item.id).filter((id) => designCase.empty.includes(id));
  if (empty.join(", ") !== wanted.join(", ")) {
    findings.push(`empty sections are ${empty.join(", ") || "none"}, expected ${wanted.join(", ") || "none"}`);
  }
  if (designCase.minPages !== undefined && view.pages < designCase.minPages) {
    findings.push(`${view.pages} pages, expected at least ${designCase.minPages}`);
  }
  return [...findings, ...(designCase.facts?.(view) ?? [])];
}

function buildReport(designCase: DesignCase, day: ReportDay): DailyReport {
  const window = utcDayWindow(day.date);
  return computeReport({
    reportDate: day.date,
    businessId: BUSINESS_ID,
    source: "sample",
    windowStart: window.start,
    windowEnd: window.end,
    turns: designCase.turns.map(parseTurn).sort(byTurnId),
    sessions: designCase.sessions.map(parseSession).sort(bySessionId),
  });
}

/**
 * Runs one case through the same parse, compute, and render steps as the
 * pipeline, then grades the result one area at a time.
 */
export async function runCase(designCase: DesignCase, tamper: Tamper = {}): Promise<CaseResult> {
  const result: CaseResult = { id: designCase.id, group: designCase.group, areas: [], metrics: {} };
  if (designCase.kind === "rejects") {
    let message = "";
    try {
      buildReport(designCase, DEFAULT_DAY);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    const findings: string[] = [];
    if (message === "") {
      findings.push("invalid rows were accepted and would have been charted");
    } else if (!designCase.error.test(message)) {
      findings.push(`refused with "${message}", expected ${String(designCase.error)}`);
    }
    result.areas.push({ area: "rejects", findings });
    return result;
  }

  const day = designCase.day ?? DEFAULT_DAY;
  const built = buildReport(designCase, day);
  const report = tamper.report ? tamper.report(built) : built;
  const first = await renderPdf(report);
  const second = await renderPdf(report);
  const view = viewOf(tamper.marks ? tamper.marks(first.marks) : first.marks);
  const expected = expectedFor(designCase.turns, designCase.sessions);
  const read = readPdf(first.pdf);
  const pdfPages = tamper.pdf ? tamper.pdf(read) : read;

  result.areas.push(
    { area: "structure", findings: checkStructure(view) },
    { area: "cover", findings: checkCover(view, expected, day) },
  );
  contract.forEach((spec, index) => {
    const section = view.sections.find((item) => item.id === spec.id);
    result.areas.push({ area: spec.id, findings: checkSection(section, spec, index, expected) });
  });
  result.areas.push(
    { area: "geometry", findings: checkGeometry(view) },
    { area: "pagination", findings: checkPagination(view, pdfPages, day) },
    { area: "artifact", findings: checkArtifact(first.pdf, second.pdf, view, pdfPages) },
    { area: "highlights", findings: checkHighlights(renderHighlights(report), expected, day) },
    { area: "scenario", findings: checkScenario(designCase, view) },
  );
  result.metrics = {
    pages: view.pages,
    table_rows: view.sections.reduce((total, item) => total + item.rows.length, 0),
    bars: view.marks.filter((mark) => mark.role === "bar").length,
    pdf_bytes: first.pdf.length,
  };
  return result;
}

export function failedAreas(result: CaseResult): AreaResult[] {
  return result.areas.filter((area) => area.findings.length > 0);
}
