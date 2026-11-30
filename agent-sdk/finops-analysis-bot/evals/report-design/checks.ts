import PDFDocument from "pdfkit";

import { utcDayWindow } from "../../bot/lib/dates.js";
import { renderHighlights } from "../../bot/lib/highlights.js";
import { computeReport, type DailyReport } from "../../bot/lib/metrics.js";
import { renderPdf, type LayoutMark, type RectMark, type TextMark } from "../../bot/lib/pdf.js";
import { bySessionId, byTurnId, parseSession, parseTurn } from "../../bot/lib/rows.js";
import { theme, type SectionId } from "../../bot/lib/theme.js";
import { BUSINESS_ID, REPORT_DATE, type CaseGroup, type DesignCase, type RenderCase } from "./cases.js";
import { rects, texts, viewOf, type ReportView, type SectionView } from "./layout.js";
import { average, count, expectedFor, share, usd, type Expected, type Line } from "./oracle.js";
import { readPdf } from "./pdf-reader.js";

/**
 * The design contract: section order, titles, and table columns. It is
 * written out here, not read from theme.ts, so a renamed section or a
 * changed column fails an eval instead of passing unnoticed.
 */
export const contract: readonly { id: SectionId; title: string; columns: readonly string[] }[] = [
  {
    id: "model_spend",
    title: "Breakdown of model spend",
    columns: ["Model", "Turns", "Input", "Output", "Cost", "Share"],
  },
  { id: "cost_per_category", title: "Cost per category", columns: ["Category", "Count", "Cost", "Share"] },
  { id: "cost_per_feature", title: "Cost per feature", columns: ["Feature", "Count", "Cost", "Share"] },
  { id: "cost_per_bugfix", title: "Cost per bugfix", columns: ["Bugfix", "Count", "Cost", "Share"] },
  { id: "breakdown_by_team", title: "Breakdown by team", columns: ["Team", "Count", "Cost", "Share"] },
  {
    id: "expenditure_on_failures",
    title: "Expenditure on failures",
    columns: ["Turn", "Model", "Team", "Ticket", "Cost"],
  },
  { id: "tool_calls", title: "Tool calls spending breakdown", columns: ["Tool", "Count", "Cost", "Share"] },
  {
    id: "ticket_in_progress_to_failure",
    title: "Ticket in-progress to failure cost",
    columns: ["Ticket", "Turns", "Cost"],
  },
];

/** The largest amount in a chart is drawn this wide. Every other bar is in proportion. */
export const FULL_BAR = 200;

const TILE_LABELS = ["Avg cost per turn", "Highest spending turn", "Avg cost per session", "Highest spending session"];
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
};

type SectionExpectation = {
  rows: string[][];
  /** Columns that hold names or ids. These may be cut to fit their column. */
  labelColumns: number[];
  hasShare: boolean;
  bars: { label: string; cents: number }[];
};

type Box = { x: number; y: number; width: number; height: number };

const ruler = new PDFDocument({ autoFirstPage: false });

function drawnWidth(mark: TextMark): number {
  return ruler.font(mark.font).fontSize(mark.size).widthOfString(mark.value);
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

/** True when `printed` is `full`, or `full` cut short and ended with "...". */
export function sameLabel(printed: string, full: string): boolean {
  const drawable = full.replace(UNDRAWABLE, "?");
  if (printed === drawable) {
    return true;
  }
  const kept = printed.slice(0, -3);
  return printed.endsWith("...") && kept.length < drawable.length && drawable.startsWith(kept);
}

function moneyRows(lines: readonly Line[]): string[][] {
  const whole = lines.reduce((sum, line) => sum + line.cents, 0);
  return lines.map((line) => [line.key, count(line.count), usd(line.cents), share(line.cents, whole)]);
}

function moneySection(lines: readonly Line[]): SectionExpectation {
  return {
    rows: moneyRows(lines),
    labelColumns: [0],
    hasShare: true,
    bars: lines.map((line) => ({ label: line.key, cents: line.cents })),
  };
}

function expectationFor(id: SectionId, expected: Expected): SectionExpectation {
  switch (id) {
    case "model_spend":
      return {
        rows: expected.models.map((line) => [
          line.key,
          count(line.count),
          count(line.input),
          count(line.output),
          usd(line.cents),
          share(line.cents, expected.turnSpend),
        ]),
        labelColumns: [0],
        hasShare: true,
        bars: expected.models.map((line) => ({ label: line.key, cents: line.cents })),
      };
    case "cost_per_category":
      return moneySection(expected.categories);
    case "cost_per_feature":
      return moneySection(expected.features);
    case "cost_per_bugfix":
      return moneySection(expected.bugfixes);
    case "breakdown_by_team":
      return moneySection(expected.teams);
    case "expenditure_on_failures":
      return {
        rows: expected.failures.map((line) => [line.id, line.model, line.team, line.ticket, usd(line.cents)]),
        labelColumns: [0, 1, 2, 3],
        hasShare: false,
        bars: [
          { label: "success", cents: expected.turnSpend - expected.failureSpend },
          { label: "failure", cents: expected.failureSpend },
        ],
      };
    case "tool_calls":
      return moneySection(expected.tools);
    case "ticket_in_progress_to_failure":
      return {
        rows: expected.tickets.map((line) => [line.key, count(line.count), usd(line.cents)]),
        labelColumns: [0],
        hasShare: false,
        bars: expected.tickets.map((line) => ({ label: line.key, cents: line.cents })),
      };
    default: {
      const neverId: never = id;
      throw new Error(`No expectation for section ${String(neverId)}`);
    }
  }
}

function checkTable(view: SectionView, columns: readonly string[], want: SectionExpectation): string[] {
  const findings: string[] = [];
  if (view.headers.join(" | ") !== columns.join(" | ")) {
    findings.push(`table columns are ${view.headers.join(" | ") || "missing"}, expected ${columns.join(" | ")}`);
  }
  if (want.rows.length === 0) {
    if (!view.empty) findings.push("the table has no rows but did not say so");
    if (view.rows.length > 0) findings.push(`the table printed ${view.rows.length} rows, expected none`);
    return findings;
  }
  if (view.empty) findings.push("the table says it has no rows beside its rows");
  if (view.rows.length !== want.rows.length) {
    findings.push(`the table printed ${view.rows.length} rows, expected ${want.rows.length}`);
  }
  want.rows.forEach((row, rowIndex) => {
    row.forEach((cell, column) => {
      const printed = view.rows[rowIndex]?.[column] ?? "";
      const same = want.labelColumns.includes(column) ? sameLabel(printed, cell) : printed === cell;
      if (!same) {
        findings.push(`row ${rowIndex + 1} ${columns[column]} printed "${printed}", expected "${cell}"`);
      }
    });
  });
  if (want.hasShare) {
    const shares = view.rows.map((row) => Number.parseFloat(row.at(-1) ?? ""));
    const sum = shares.reduce((total, value) => total + value, 0);
    const whole = want.bars.reduce((total, bar) => total + bar.cents, 0);
    const target = whole === 0 ? 0 : 100;
    if (shares.some((value) => Number.isNaN(value) || value < 0 || value > 100)) {
      findings.push("a share is outside 0% to 100%");
    } else if (Math.abs(sum - target) > shares.length * 0.05 + SLACK) {
      findings.push(`shares sum to ${sum.toFixed(1)}%, expected ${target}% within rounding`);
    }
  }
  return findings;
}

/** Cells line up under their header, and columns do not run into each other. */
function checkColumns(view: SectionView): string[] {
  const findings: string[] = [];
  const heads = texts(view.marks, "table_head").slice(0, view.headers.length);
  heads.forEach((head, column) => {
    const next = heads[column + 1];
    if (next && head.x + head.width > next.x + SLACK) {
      findings.push(`column ${head.value} runs into column ${next.value}`);
    }
  });
  for (const cell of [...texts(view.marks, "table_head"), ...texts(view.marks, "table_cell")]) {
    const head = heads[cell.column ?? 0];
    if (!head || Math.abs(cell.x - head.x) > SLACK || Math.abs(cell.width - head.width) > SLACK) {
      findings.push(`"${cell.value}" is not aligned under its column header`);
    }
  }
  return findings;
}

function checkBars(view: SectionView, want: SectionExpectation): string[] {
  const findings: string[] = [];
  const stray = rects(view.marks, "bar").length - view.bars.filter((bar) => bar.bar).length;
  if (stray !== 0) findings.push("a bar was drawn without a label and a value");
  if (view.bars.length !== want.bars.length) {
    findings.push(`the chart has ${view.bars.length} bars, expected ${want.bars.length}`);
    return findings;
  }
  const max = Math.max(0, ...want.bars.map((bar) => bar.cents));
  const left = view.bars.find((bar) => bar.bar)?.bar?.x;
  want.bars.forEach((wanted, index) => {
    const row = view.bars[index];
    if (!row) return;
    const name = `bar ${index + 1} (${wanted.label.slice(0, 24)})`;
    if (!sameLabel(row.label.value, wanted.label)) {
      findings.push(`${name} is labelled "${row.label.value}"`);
    }
    if (row.value.value !== usd(wanted.cents)) {
      findings.push(`${name} shows ${row.value.value}, expected ${usd(wanted.cents)}`);
    }
    const width = row.bar?.width ?? 0;
    if (wanted.cents === 0) {
      if (width !== 0) findings.push(`${name} is ${width}pt wide for a zero amount`);
      return;
    }
    const ideal = Math.max(1, (wanted.cents / max) * FULL_BAR);
    if (!row.bar || width < 1) {
      findings.push(`${name} has no visible bar for ${usd(wanted.cents)}`);
      return;
    }
    if (Math.abs(width - ideal) > 0.5 + SLACK) {
      findings.push(`${name} is ${width}pt wide, expected ${ideal.toFixed(1)}pt of ${FULL_BAR}pt`);
    }
    const color = theme.color.bars[index % theme.color.bars.length];
    if (row.bar.color !== color) {
      findings.push(`${name} is ${row.bar.color}, expected ${color} from the palette`);
    }
    if (row.bar.x !== left) findings.push(`${name} does not start on the chart's left edge`);
    if (row.bar.y !== row.label.y || row.value.y !== row.label.y) {
      findings.push(`${name} is not on the same line as its label and value`);
    }
    if (row.bar.page !== row.label.page || row.value.page !== row.label.page) {
      findings.push(`${name} is split across pages`);
    }
    if (row.label.x + row.label.width > row.bar.x + SLACK || row.bar.x + row.bar.width > row.value.x + SLACK) {
      findings.push(`${name} overlaps its label or value`);
    }
  });
  return findings;
}

function checkTiles(view: SectionView, expected: Expected): string[] {
  const findings: string[] = [];
  const want = [
    [average(expected.turnSpend, expected.turnCount), `${count(expected.turnCount)} turns`],
    [usd(expected.highestTurn?.cents ?? 0), expected.highestTurn?.id ?? "none"],
    [average(expected.sessionSpend, expected.sessionCount), `${count(expected.sessionCount)} sessions`],
    [usd(expected.highestSession?.cents ?? 0), expected.highestSession?.id ?? "none"],
  ];
  if (view.tiles.length !== TILE_LABELS.length) {
    findings.push(`${view.tiles.length} tiles drawn, expected ${TILE_LABELS.length}`);
    return findings;
  }
  const boxes = rects(view.marks, "tile_box");
  TILE_LABELS.forEach((label, index) => {
    const tile = view.tiles[index];
    const [value = "", caption = ""] = want[index] ?? [];
    if (tile?.label !== label) findings.push(`tile ${index + 1} is labelled "${tile?.label}", expected "${label}"`);
    if (tile?.value !== value) findings.push(`${label} shows ${tile?.value}, expected ${value}`);
    if (!sameLabel(tile?.caption ?? "", caption))
      findings.push(`${label} caption is "${tile?.caption}", expected "${caption}"`);
    const box = boxes[index];
    const inside = view.marks.filter(
      (mark): mark is TextMark => mark.kind === "text" && mark.role.startsWith("tile_") && mark.row === index,
    );
    if (
      !box ||
      inside.some(
        (mark) =>
          mark.x < box.x ||
          mark.x + mark.width > box.x + box.width + SLACK ||
          mark.y < box.y ||
          mark.y + mark.size > box.y + box.height,
      )
    ) {
      findings.push(`${label} text is not inside its tile`);
    }
  });
  return findings;
}

function checkNotes(view: SectionView, expected: Expected): string[] {
  const need = (line: string | undefined, parts: string[]): string[] =>
    parts.filter((part) => !line?.includes(part)).map((part) => `summary line "${line ?? ""}" is missing ${part}`);
  if (view.id === "expenditure_on_failures") {
    return [
      ...need(view.notes[0], [
        usd(expected.failureSpend),
        share(expected.failureSpend, expected.turnSpend),
        `${count(expected.failures.length)} turns`,
      ]),
      ...need(view.notes[1], [usd(expected.failureSessionSpend), `${count(expected.failureSessionCount)} sessions`]),
    ];
  }
  if (view.id === "ticket_in_progress_to_failure") {
    return need(view.notes[0], [`${count(expected.tickets.length)} tickets`, usd(expected.ticketSpend)]);
  }
  return view.notes.length === 0 ? [] : ["an unexpected summary line was drawn"];
}

function checkSection(view: SectionView | undefined, spec: (typeof contract)[number], expected: Expected): string[] {
  if (!view) {
    return ["the section was not drawn"];
  }
  const want = expectationFor(spec.id, expected);
  const findings: string[] = [];
  if (view.title !== spec.title) findings.push(`title is "${view.title}", expected "${spec.title}"`);
  if (view.definition.trim() === "") findings.push("the section has no definition line");
  findings.push(...checkTable(view, spec.columns, want), ...checkColumns(view), ...checkBars(view, want));
  if (spec.id === "model_spend") {
    findings.push(...checkTiles(view, expected));
  } else if (view.tiles.length > 0) {
    findings.push("tiles were drawn outside the model spend section");
  }
  findings.push(...checkNotes(view, expected));
  return findings;
}

function checkStructure(view: ReportView, expected: Expected): string[] {
  const findings: string[] = [];
  for (const summary of texts(view.marks, "page_summary")) {
    for (const figure of [`Turn spend ${usd(expected.turnSpend)}`, `Session spend ${usd(expected.sessionSpend)}`]) {
      if (!summary.value.includes(figure)) findings.push(`page ${summary.page + 1} header is missing "${figure}"`);
    }
  }
  if (texts(view.marks, "page_meta").some((mark) => !mark.value.includes(REPORT_DATE))) {
    findings.push(`a page header does not name the report date ${REPORT_DATE}`);
  }
  const drawn = view.sections.map((item) => item.id).join(", ");
  const wanted = contract.map((item) => item.id).join(", ");
  if (drawn !== wanted) findings.push(`sections are ${drawn || "missing"}, expected ${wanted}`);
  for (const item of view.sections) {
    const titles = texts(item.marks, "section_title").length;
    const rules = rects(item.marks, "section_rule").length;
    if (titles !== 1 || rules !== 1)
      findings.push(`${item.id} drew ${titles} titles and ${rules} rules, expected one of each`);
  }
  return findings;
}

function checkGeometry(view: ReportView): string[] {
  const findings: string[] = [];
  for (const mark of view.marks) {
    const name = mark.kind === "text" ? `"${mark.value.slice(0, 40)}"` : mark.role;
    const where = `${name} on page ${mark.page + 1}`;
    if (mark.role !== "page_band" && (mark.x < theme.page.margin - SLACK || mark.x + mark.width > RIGHT_EDGE + SLACK)) {
      findings.push(`${where} is outside the side margins`);
    }
    if (mark.section && mark.y + mark.height > theme.page.bottomLimit + SLACK) {
      findings.push(`${where} is below the page's bottom limit`);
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

function checkPagination(view: ReportView): string[] {
  const findings: string[] = [];
  for (let page = 0; page < view.pages; page += 1) {
    const onPage = view.marks.filter((mark) => mark.page === page);
    if (onPage[0]?.role !== "page_band") findings.push(`page ${page + 1} does not start with the header band`);
    for (const role of ["page_title", "page_meta", "page_source", "page_summary"] as const) {
      if (texts(onPage, role).length !== 1)
        findings.push(`page ${page + 1} has ${texts(onPage, role).length} ${role} lines, expected 1`);
    }
    const footer = texts(onPage, "page_footer")[0]?.value;
    if (footer !== `Page ${page + 1} of ${view.pages}`) {
      findings.push(`page ${page + 1} footer reads "${footer ?? ""}", expected "Page ${page + 1} of ${view.pages}"`);
    }
  }
  for (const item of view.sections) {
    const title = texts(item.marks, "section_title")[0];
    const rule = item.marks.findIndex((mark) => mark.role === "section_rule");
    const first = item.marks[rule + 1];
    if (title && first && first.page !== title.page) {
      findings.push(`${item.id} heading is alone at the foot of page ${title.page + 1}`);
    }
    let headerPage = -1;
    for (const mark of item.marks) {
      if (mark.role === "table_head_band") headerPage = mark.page;
      if ((mark.role === "table_cell" || mark.role === "table_empty") && mark.page !== headerPage) {
        findings.push(`${item.id} table continues on page ${mark.page + 1} without its header row`);
        break;
      }
    }
  }
  return findings;
}

function squash(parts: readonly string[]): string {
  return parts.join("").replace(/\s+/g, "");
}

/** The marks are the renderer's own account. This confirms the file agrees with it. */
function checkArtifact(first: Buffer, second: Buffer, view: ReportView): string[] {
  const findings: string[] = [];
  const source = first.toString("latin1");
  if (!source.startsWith("%PDF-") || !source.trimEnd().endsWith("%%EOF"))
    findings.push("the output is not a complete PDF");
  if (!first.equals(second)) findings.push("two renders of the same rows produced different bytes");
  const pages = readPdf(first);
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

/** The Slack message must carry the same figures as the PDF. */
function checkHighlights(highlights: string, expected: Expected): string[] {
  const topTeam = expected.teams[0];
  const figures = [
    `Turns ${expected.turnCount}`,
    `sessions ${expected.sessionCount}`,
    usd(expected.turnSpend),
    average(expected.turnSpend, expected.turnCount),
    average(expected.sessionSpend, expected.sessionCount),
    `${expected.highestTurn?.id ?? "none"} ${usd(expected.highestTurn?.cents ?? 0)}`,
    `${expected.highestSession?.id ?? "none"} ${usd(expected.highestSession?.cents ?? 0)}`,
    `${usd(expected.failureSpend)} (${share(expected.failureSpend, expected.turnSpend)}`,
    `${topTeam?.key ?? "none"} ${usd(topTeam?.cents ?? 0)}`,
    `${usd(expected.ticketSpend)} across ${expected.tickets.length} tickets`,
  ];
  return figures.filter((figure) => !highlights.includes(figure)).map((figure) => `highlights are missing "${figure}"`);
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

function buildReport(designCase: DesignCase): DailyReport {
  const window = utcDayWindow(REPORT_DATE);
  return computeReport({
    reportDate: REPORT_DATE,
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
      buildReport(designCase);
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

  const built = buildReport(designCase);
  const report = tamper.report ? tamper.report(built) : built;
  const first = await renderPdf(report);
  const second = await renderPdf(report);
  const view = viewOf(tamper.marks ? tamper.marks(first.marks) : first.marks);
  const expected = expectedFor(designCase.turns, designCase.sessions);

  result.areas.push({ area: "structure", findings: checkStructure(view, expected) });
  for (const spec of contract) {
    const section = view.sections.find((item) => item.id === spec.id);
    result.areas.push({ area: spec.id, findings: checkSection(section, spec, expected) });
  }
  result.areas.push(
    { area: "geometry", findings: checkGeometry(view) },
    { area: "pagination", findings: checkPagination(view) },
    { area: "artifact", findings: checkArtifact(first.pdf, second.pdf, view) },
    { area: "highlights", findings: checkHighlights(renderHighlights(report), expected) },
    { area: "scenario", findings: checkScenario(designCase, view) },
  );
  result.metrics = {
    pages: view.pages,
    table_rows: view.sections.reduce((sum, item) => sum + item.rows.length, 0),
    bars: view.marks.filter((mark) => mark.role === "bar").length,
    pdf_bytes: first.pdf.length,
  };
  return result;
}

export function failedAreas(result: CaseResult): AreaResult[] {
  return result.areas.filter((area) => area.findings.length > 0);
}
