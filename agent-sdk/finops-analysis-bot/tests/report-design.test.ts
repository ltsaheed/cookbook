import assert from "node:assert/strict";
import test from "node:test";

import type { DailyReport } from "../bot/lib/metrics.js";
import type { LayoutMark, MarkRole, MarkSection } from "../bot/lib/pdf.js";
import { theme } from "../bot/lib/theme.js";
import { designCases, type CaseGroup } from "../evals/report-design/cases.js";
import { failedAreas, runCase, sameLabel, type Tamper } from "../evals/report-design/checks.js";

type Match = (mark: LayoutMark) => boolean;

function at(section: MarkSection, role: MarkRole, row?: number, column?: number): Match {
  return (mark) =>
    mark.section === section &&
    mark.role === role &&
    (row === undefined || mark.row === row) &&
    (column === undefined || mark.column === column);
}

/** Edits the first mark that matches. */
function change(marks: LayoutMark[], match: Match, edit: (mark: LayoutMark) => LayoutMark): LayoutMark[] {
  const index = marks.findIndex(match);
  assert.ok(index >= 0, "the tamper matched no mark");
  return marks.map((mark, position) => (position === index ? edit(mark) : mark));
}

/** Edits every mark that matches. */
function changeAll(marks: LayoutMark[], match: Match, edit: (mark: LayoutMark) => LayoutMark): LayoutMark[] {
  assert.ok(marks.some(match), "the tamper matched no mark");
  return marks.map((mark) => (match(mark) ? edit(mark) : mark));
}

function retext(value: string): (mark: LayoutMark) => LayoutMark {
  return (mark) => (mark.kind === "text" ? { ...mark, value } : mark);
}

function drop(marks: LayoutMark[], match: Match): LayoutMark[] {
  const kept = marks.filter((mark) => !match(mark));
  assert.ok(kept.length < marks.length, "the tamper matched no mark");
  return kept;
}

function report(edit: (report: DailyReport) => Partial<DailyReport>): Tamper {
  return { report: (built) => ({ ...built, ...edit(built) }) };
}

function swapFirstTwo<T extends { cents: number }>(rows: readonly T[]): T[] {
  const [first, second, ...rest] = rows;
  if (!first || !second) return [...rows];
  return [{ ...first, cents: second.cents }, { ...second, cents: first.cents }, ...rest];
}

type Breakage = {
  name: string;
  caseId: string;
  /** The area that must fail. Other areas may fail too. */
  area: string;
  tamper: Tamper;
};

const MIXED = "correct-mixed-day";
const EMPTY = "missing-empty-day";
const MANY = "distorted-many-rows";

const breakages: Breakage[] = [
  {
    name: "team rows are out of order",
    caseId: MIXED,
    area: "breakdown_by_team",
    tamper: report((built) => ({ byTeam: [...built.byTeam].reverse() })),
  },
  {
    name: "a model row is dropped",
    caseId: MIXED,
    area: "model_spend",
    tamper: report((built) => ({ byModel: built.byModel.slice(1) })),
  },
  {
    name: "the average turn cost divides by sessions",
    caseId: MIXED,
    area: "model_spend",
    tamper: report((built) => ({ avgTurn: built.avgSession })),
  },
  {
    name: "the highest turn is not the highest",
    caseId: MIXED,
    area: "model_spend",
    tamper: report((built) => ({ highestTurn: { id: "turn_0010", cents: 5, model: "grok-4.7" } })),
  },
  {
    name: "category counts are off by one",
    caseId: MIXED,
    area: "cost_per_category",
    tamper: report((built) => ({ byCategory: built.byCategory.map((row) => ({ ...row, count: row.count + 1 })) })),
  },
  {
    name: "a feature cost is one cent off",
    caseId: MIXED,
    area: "cost_per_feature",
    tamper: report((built) => ({
      byFeature: built.byFeature.map((row, index) => (index === 0 ? { ...row, cents: row.cents + 1 } : row)),
    })),
  },
  {
    name: "bugfix spend lands under the wrong key",
    caseId: MIXED,
    area: "cost_per_bugfix",
    tamper: report((built) => ({ byBugfix: swapFirstTwo(built.byBugfix) })),
  },
  {
    name: "tool cost lands under the wrong tool",
    caseId: MIXED,
    area: "tool_calls",
    tamper: report((built) => ({ byTool: swapFirstTwo(built.byTool) })),
  },
  {
    name: "the failure share is wrong",
    caseId: MIXED,
    area: "expenditure_on_failures",
    tamper: report(() => ({ failureShare: "99.9%" })),
  },
  {
    name: "a failed turn is missing from the failure table",
    caseId: MIXED,
    area: "expenditure_on_failures",
    tamper: report((built) => ({ failureTurns: built.failureTurns.slice(1) })),
  },
  {
    name: "a ticket that never failed is counted",
    caseId: MIXED,
    area: "ticket_in_progress_to_failure",
    tamper: report((built) => ({
      tickets: [...built.tickets, { id: "T-5", cents: 125, turns: 1 }],
      ticketFailureCount: built.ticketFailureCount + 1,
      ticketFailureSpendCents: built.ticketFailureSpendCents + 125,
    })),
  },
  {
    name: "session spend is added to turn spend",
    caseId: MIXED,
    area: "cover",
    tamper: report((built) => ({ turnSpendCents: built.turnSpendCents + built.sessionSpendCents })),
  },
  {
    name: "the cover names the wrong top model",
    caseId: MIXED,
    area: "cover",
    tamper: report((built) => ({ byModel: [...built.byModel].reverse() })),
  },
  {
    name: "the Slack highlights name the wrong top team",
    caseId: MIXED,
    area: "highlights",
    tamper: report((built) => ({ byTeam: [...built.byTeam].reverse() })),
  },
  {
    name: "a bar is not in proportion to its amount",
    caseId: MIXED,
    area: "breakdown_by_team",
    tamper: {
      marks: (marks) =>
        change(marks, at("breakdown_by_team", "bar", 1), (mark) => ({ ...mark, width: mark.width + 20 })),
    },
  },
  {
    name: "an ordinary bar is drawn in the failure colour",
    caseId: MIXED,
    area: "cost_per_category",
    tamper: {
      marks: (marks) =>
        change(marks, at("cost_per_category", "bar", 0), (mark) => ({ ...mark, color: theme.color.danger })),
    },
  },
  {
    name: "the failure bar is not drawn in the failure colour",
    caseId: MIXED,
    area: "expenditure_on_failures",
    tamper: {
      marks: (marks) =>
        change(marks, at("expenditure_on_failures", "bar", 1), (mark) => ({ ...mark, color: theme.color.accent })),
    },
  },
  {
    name: "a failure tile is not marked in the failure colour",
    caseId: MIXED,
    area: "expenditure_on_failures",
    tamper: {
      marks: (marks) =>
        change(marks, at("expenditure_on_failures", "tile_accent", 0), (mark) => ({
          ...mark,
          color: theme.color.accent,
        })),
    },
  },
  {
    name: "a bar has no track behind it",
    caseId: MIXED,
    area: "breakdown_by_team",
    tamper: { marks: (marks) => drop(marks, at("breakdown_by_team", "bar_track", 0)) },
  },
  {
    name: "a chart has no caption",
    caseId: MIXED,
    area: "tool_calls",
    tamper: { marks: (marks) => drop(marks, at("tool_calls", "bar_caption")) },
  },
  {
    name: "an amount above zero has no bar",
    caseId: MIXED,
    area: "cost_per_category",
    tamper: { marks: (marks) => drop(marks, at("cost_per_category", "bar", 1)) },
  },
  {
    name: "a table column is renamed",
    caseId: MIXED,
    area: "tool_calls",
    tamper: {
      marks: (marks) => change(marks, at("tool_calls", "table_head", undefined, 2), retext("SPEND")),
    },
  },
  {
    name: "a table has no total row",
    caseId: MIXED,
    area: "cost_per_category",
    tamper: { marks: (marks) => drop(marks, at("cost_per_category", "table_total")) },
  },
  {
    name: "a total does not add up",
    caseId: MIXED,
    area: "breakdown_by_team",
    tamper: { marks: (marks) => change(marks, at("breakdown_by_team", "table_total", undefined, 2), retext("$1.00")) },
  },
  {
    name: "a number column is left-aligned",
    caseId: MIXED,
    area: "breakdown_by_team",
    tamper: {
      marks: (marks) =>
        change(marks, at("breakdown_by_team", "table_cell", 0, 2), (mark) =>
          mark.kind === "text" ? { ...mark, align: "left" } : mark,
        ),
    },
  },
  {
    name: "a figure is cut short",
    caseId: MIXED,
    area: "cover",
    tamper: { marks: (marks) => change(marks, at("cover", "tile_value", 0), retext("$1...")) },
  },
  {
    name: "the cover writes the wrong day",
    caseId: MIXED,
    area: "cover",
    tamper: {
      marks: (marks) =>
        change(
          marks,
          (mark) => mark.kind === "text" && mark.role === "cover_text" && mark.value.startsWith("Sunday"),
          retext("Monday, 30 November 2026"),
        ),
    },
  },
  {
    name: "the contents list points at the wrong page",
    caseId: MIXED,
    area: "cover",
    tamper: { marks: (marks) => change(marks, at("cover", "contents_page", 3), retext("9")) },
  },
  {
    name: "the contents list misses a section",
    caseId: MIXED,
    area: "cover",
    tamper: {
      marks: (marks) =>
        drop(marks, (mark) => mark.section === "cover" && mark.role.startsWith("contents_") && mark.row === 7),
    },
  },
  {
    name: "a tile shows the wrong figure",
    caseId: MIXED,
    area: "model_spend",
    tamper: {
      marks: (marks) => change(marks, at("model_spend", "tile_value", 0), retext("$9.9999")),
    },
  },
  {
    name: "a cell sits in the neighbouring column",
    caseId: MIXED,
    area: "breakdown_by_team",
    tamper: {
      marks: (marks) =>
        change(marks, at("breakdown_by_team", "table_cell", 0, 1), (mark) => ({ ...mark, x: mark.x + 60 })),
    },
  },
  {
    name: "an empty table says nothing",
    caseId: EMPTY,
    area: "cost_per_feature",
    tamper: { marks: (marks) => drop(marks, at("cost_per_feature", "table_empty")) },
  },
  {
    name: "an empty section draws a bar",
    caseId: EMPTY,
    area: "cost_per_bugfix",
    tamper: {
      marks: (marks) => [
        ...marks,
        {
          kind: "rect",
          role: "bar",
          section: "cost_per_bugfix",
          page: 1,
          x: 188,
          y: 700,
          width: 50,
          height: 7,
          color: theme.color.accent,
          row: 0,
        },
      ],
    },
  },
  {
    name: "a label is wider than its column",
    caseId: MIXED,
    area: "geometry",
    tamper: {
      marks: (marks) =>
        change(
          marks,
          at("expenditure_on_failures", "table_cell", 0, 0),
          retext("turn_0004-with-a-suffix-that-is-far-too-long-for-the-column"),
        ),
    },
  },
  {
    name: "a row is drawn below the bottom limit",
    caseId: MIXED,
    area: "geometry",
    tamper: {
      marks: (marks) => change(marks, at("cost_per_category", "table_cell", 0, 0), (mark) => ({ ...mark, y: 810 })),
    },
  },
  {
    name: "a section runs into the page header",
    caseId: MIXED,
    area: "geometry",
    tamper: {
      marks: (marks) => change(marks, at("cost_per_category", "section_title"), (mark) => ({ ...mark, y: 40 })),
    },
  },
  {
    name: "two rows are printed on the same line",
    caseId: MIXED,
    area: "geometry",
    tamper: {
      marks: (marks) => {
        const above = marks.find(at("breakdown_by_team", "table_cell", 0, 0));
        return change(marks, at("breakdown_by_team", "table_cell", 1, 0), (mark) => ({ ...mark, y: above?.y ?? 0 }));
      },
    },
  },
  {
    name: "a table crosses a page without repeating its header row",
    caseId: MANY,
    area: "pagination",
    tamper: {
      marks: (marks) => {
        const first = marks.find(at("breakdown_by_team", "table_head_rule"));
        return drop(
          marks,
          (mark) =>
            mark.section === "breakdown_by_team" &&
            (mark.role === "table_head_rule" || mark.role === "table_head") &&
            mark.page !== first?.page,
        );
      },
    },
  },
  {
    name: "a footer has the wrong page count",
    caseId: MIXED,
    area: "pagination",
    tamper: {
      marks: (marks) => change(marks, (mark) => mark.role === "footer_page" && mark.page === 0, retext("Page 1 of 9")),
    },
  },
  {
    name: "a page has no header",
    caseId: MIXED,
    area: "pagination",
    tamper: { marks: (marks) => drop(marks, (mark) => mark.role === "page_title" && mark.page === 1) },
  },
  {
    name: "a page draws a logo",
    caseId: MIXED,
    area: "pagination",
    tamper: { pdf: (pages) => pages.map((page, index) => (index === 1 ? { ...page, outlines: 1 } : page)) },
  },
  {
    name: "a footer does not name the data source",
    caseId: MIXED,
    area: "pagination",
    tamper: {
      marks: (marks) =>
        change(
          marks,
          (mark) => mark.role === "footer_source" && mark.page === 2,
          retext("Grok Build  |  2026-11-29 UTC"),
        ),
    },
  },
  {
    name: "a page header prints the business id, not its name",
    caseId: MIXED,
    area: "pagination",
    tamper: {
      marks: (marks) =>
        change(marks, (mark) => mark.role === "page_meta" && mark.page === 1, retext("2026-11-29 UTC  |  cursor")),
    },
  },
  {
    name: "the cover prints the business id, not its name",
    caseId: MIXED,
    area: "cover",
    tamper: { marks: (marks) => change(marks, at("cover", "cover_fact_value", 1), retext("cursor")) },
  },
  {
    name: "the cover carries the old report name",
    caseId: MIXED,
    area: "cover",
    tamper: {
      marks: (marks) =>
        change(
          marks,
          (mark) => mark.kind === "text" && mark.role === "cover_text" && mark.value.endsWith("FinOps"),
          retext("Cursor FinOps"),
        ),
    },
  },
  {
    name: "a page header carries the old report name",
    caseId: MIXED,
    area: "pagination",
    tamper: {
      marks: (marks) =>
        change(marks, (mark) => mark.role === "page_title" && mark.page === 2, retext("Cursor FinOps Daily Report")),
    },
  },
  {
    name: "the Slack highlights name another business",
    caseId: MIXED,
    area: "highlights",
    tamper: report(() => ({ businessId: "another-business" })),
  },
  {
    name: "a short chart is split across two pages",
    caseId: MIXED,
    area: "pagination",
    tamper: {
      marks: (marks) =>
        changeAll(
          marks,
          (mark) => mark.section === "cost_per_category" && mark.role.startsWith("bar") && (mark.row ?? 0) >= 1,
          (mark) => ({ ...mark, page: mark.page + 1 }),
        ),
    },
  },
  {
    name: "a heading is stranded at the foot of the previous page",
    caseId: MIXED,
    area: "pagination",
    tamper: {
      marks: (marks) =>
        change(
          marks,
          (mark) => mark.role === "section_title" && mark.page > 0,
          (mark) => ({ ...mark, page: mark.page - 1 }),
        ),
    },
  },
  {
    name: "two sections swap places",
    caseId: MIXED,
    area: "structure",
    tamper: {
      marks: (marks) =>
        marks.map((mark) => {
          if (mark.section === "cost_per_feature") return { ...mark, section: "cost_per_bugfix" as const };
          if (mark.section === "cost_per_bugfix") return { ...mark, section: "cost_per_feature" as const };
          return mark;
        }),
    },
  },
  {
    name: "a section is missing",
    caseId: MIXED,
    area: "structure",
    tamper: { marks: (marks) => drop(marks, (mark) => mark.section === "tool_calls") },
  },
  {
    name: "the marks describe text the PDF does not contain",
    caseId: MIXED,
    area: "artifact",
    tamper: {
      marks: (marks) =>
        change(marks, at("cost_per_category", "section_definition"), retext("Session cost summed by category.")),
    },
  },
];

test("every report design case passes", async () => {
  for (const designCase of designCases) {
    const result = await runCase(designCase);
    const failed = failedAreas(result).map((area) => `${area.area}: ${area.findings.join("; ")}`);
    assert.deepEqual(failed, [], designCase.id);
  }
});

test("design case ids are unique and every data group is covered", () => {
  const ids = designCases.map((designCase) => designCase.id);
  assert.equal(new Set(ids).size, ids.length);
  const groups: CaseGroup[] = ["correct", "missing", "distorted", "malformed"];
  for (const group of groups) {
    assert.ok(
      designCases.some((designCase) => designCase.group === group),
      group,
    );
  }
});

test("each design check fails when its part of the report is broken", async () => {
  for (const breakage of breakages) {
    const designCase = designCases.find((item) => item.id === breakage.caseId);
    assert.ok(designCase, breakage.caseId);
    const result = await runCase(designCase, breakage.tamper);
    const failed = failedAreas(result).map((area) => area.area);
    assert.ok(
      failed.includes(breakage.area),
      `${breakage.name}: expected ${breakage.area} to fail, failed areas were ${failed.join(", ") || "none"}`,
    );
  }
});

test("a cut label matches only the name it was cut from", () => {
  assert.ok(sameLabel("platform", "platform"));
  assert.ok(sameLabel("payments-recon...", "payments-reconciliation"));
  assert.ok(sameLabel("?????", "データ基盤"));
  assert.ok(!sameLabel("payments-recon...", "payments-refunds"));
  assert.ok(!sameLabel("platform...", "platform"));
  assert.ok(!sameLabel("platfor", "platform"));
});
