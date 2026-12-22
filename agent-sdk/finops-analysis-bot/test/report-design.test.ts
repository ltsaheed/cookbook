import assert from "node:assert/strict";
import test from "node:test";

import type { IDailyReport } from "../bot/lib/metrics.js";
import type { IRenderedReport } from "../bot/lib/pipeline.js";
import type { SectionId } from "../bot/lib/theme.js";
import type { CaseGroup } from "../evals/report-design/case-rows.js";
import { designCases } from "../evals/report-design/cases.js";
import { failedAreas, runCase, sameLabel, type ITamper } from "../evals/report-design/checks.js";

interface IBreakage {
  name: string;
  /** Defaults to the mixed day. */
  caseId?: string;
  /** The area that must fail. Other areas may fail too. */
  area: string;
  tamper: ITamper;
}

function report(edit: (built: IDailyReport) => Partial<IDailyReport>): ITamper {
  return { report: (built) => ({ ...built, ...edit(built) }) };
}

function svg(id: SectionId, pattern: RegExp, replacement: string): ITamper {
  return {
    rendered: (rendered) => ({
      ...rendered,
      sections: rendered.sections.map((section) => {
        if (section.id !== id) {
          return section;
        }
        assert.match(section.svg, pattern, "the tamper matched nothing");
        return { ...section, svg: section.svg.replace(pattern, replacement) };
      }),
    }),
  };
}

function rendered(edit: (built: IRenderedReport) => Partial<IRenderedReport>): ITamper {
  return { rendered: (built) => ({ ...built, ...edit(built) }) };
}

function swapFirstTwo<T extends { cents: number }>(rows: readonly T[]): T[] {
  const [first, second, ...rest] = rows;
  assert.ok(first && second);
  return [{ ...first, cents: second.cents }, { ...second, cents: first.cents }, ...rest];
}

const breakages: IBreakage[] = [
  {
    name: "team rows are out of order",
    area: "spend_by_team",
    tamper: report((built) => ({ byTeam: [...built.byTeam].reverse() })),
  },
  {
    name: "the parent message names the wrong top team",
    area: "parent_message",
    tamper: report((built) => ({ byTeam: [...built.byTeam].reverse() })),
  },
  {
    name: "the parent message names another business",
    area: "parent_message",
    tamper: report(() => ({ businessId: "another-business" })),
  },
  {
    name: "a model row is dropped",
    area: "spend_by_model",
    tamper: report((built) => ({ byModel: built.byModel.slice(1) })),
  },
  {
    name: "the average turn cost divides by sessions",
    area: "spend_by_model",
    tamper: report((built) => ({ avgTurn: built.avgSession })),
  },
  {
    name: "a feature cost is one cent off",
    area: "spend_by_work_type",
    tamper: report((built) => ({
      byFeature: built.byFeature.map((row, index) => ({
        ...row,
        cents: index === 0 ? row.cents + 1 : row.cents,
      })),
    })),
  },
  {
    name: "tool cost lands under the wrong tool",
    area: "tool_calls",
    tamper: report((built) => ({ byTool: swapFirstTwo(built.byTool) })),
  },
  {
    name: "the failure share is wrong",
    area: "failures_and_tickets",
    tamper: report(() => ({ failureShare: "99.9%" })),
  },
  {
    name: "a ticket that never failed is counted",
    area: "failures_and_tickets",
    tamper: report((built) => ({
      tickets: [...built.tickets, { id: "T-5", cents: 125, turns: 1 }],
    })),
  },
  {
    name: "session spend is added to turn spend",
    area: "parent_message",
    tamper: report((built) => ({
      turnSpendCents: built.turnSpendCents + built.sessionSpendCents,
    })),
  },
  {
    name: "an earlier day is missing from the trend",
    caseId: "correct-high-volume-day",
    area: "daily_trend",
    tamper: report((built) => ({ trend: built.trend.slice(1) })),
  },
  {
    name: "failed spend is left out of a trend column",
    caseId: "correct-high-volume-day",
    area: "daily_trend",
    tamper: report((built) => ({ trend: built.trend.map((day) => ({ ...day, failureCents: 0 })) })),
  },
  {
    name: "a bar is not in proportion to its amount",
    area: "spend_by_team",
    tamper: svg("spend_by_team", /(data-role="bar" data-row="1".*? width=")[\d.]+/, "$1300"),
  },
  {
    name: "a failure bar is drawn in the ordinary colour",
    area: "failures_and_tickets",
    tamper: svg("failures_and_tickets", /(data-role="bar".*?fill=")#B42318/, "$1#0B5CAD"),
  },
  {
    name: "a chart has the wrong title",
    area: "tool_calls",
    tamper: svg("tool_calls", /Tool call breakdown/, "Tools"),
  },
  {
    name: "an empty panel says nothing",
    caseId: "missing-empty-day",
    area: "spend_by_team",
    tamper: svg("spend_by_team", /<text data-role="empty".*?<\/text>/, ""),
  },
  {
    name: "a label runs into its bar",
    area: "geometry",
    tamper: svg("spend_by_team", /(data-role="label" data-row="0" x=")48/, "$1360"),
  },
  {
    name: "an amount is drawn past the right margin",
    area: "geometry",
    tamper: svg("spend_by_team", /(data-role="share" data-row="0" x=")\d+/, "$11190"),
  },
  {
    name: "the PNG is missing text that the SVG has",
    area: "images",
    tamper: rendered((built) => ({
      sections: built.sections.map((section) => ({
        ...section,
        svg: section.svg.replace(
          "</svg>",
          '<text data-role="note" x="600" y="100" font-size="24" fill="#111827">ink</text></svg>',
        ),
      })),
    })),
  },
  {
    name: "a PNG belongs to another chart",
    area: "images",
    tamper: rendered(({ sections }) => ({
      sections: sections.map((section) => ({ ...section, png: sections[0]?.png ?? section.png })),
    })),
  },
  {
    name: "a file is not a PNG",
    area: "images",
    tamper: rendered(({ sections }) => ({
      sections: sections.map((section) => ({ ...section, png: Buffer.from("not an image") })),
    })),
  },
  {
    name: "text is too pale to read",
    area: "images",
    tamper: svg("spend_by_team", /(data-role="subtitle".*?fill=")#4B5563/, "$1#D1D5DB"),
  },
  {
    name: "two runs give different hashes",
    area: "images",
    tamper: rendered(() => ({ reportSha256: "0" })),
  },
  {
    name: "the replies are out of order",
    area: "structure",
    tamper: rendered(({ sections }) => ({ sections: [...sections].reverse() })),
  },
];

test("every report design case passes", () => {
  for (const designCase of designCases) {
    const failed = failedAreas(runCase(designCase)).map(
      (area) => `${area.area}: ${area.findings.join("; ")}`,
    );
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

test("each design check fails when its part of the report is broken", () => {
  for (const { name, caseId = "correct-mixed-day", area, tamper } of breakages) {
    const designCase = designCases.find((item) => item.id === caseId);
    assert.ok(designCase, caseId);
    const failed = failedAreas(runCase(designCase, tamper)).map((item) => item.area);
    assert.ok(
      failed.includes(area),
      `${name}: expected ${area} to fail, failed areas were ${failed.join(", ") || "none"}`,
    );
  }
});

test("a cut label matches only the name it was cut from", () => {
  assert.ok(sameLabel("platform", "platform"));
  assert.ok(sameLabel("payments-recon…", "payments-reconciliation"));
  assert.ok(sameLabel("?????", "データ基盤"));
  assert.ok(!sameLabel("payments-recon…", "payments-refunds"));
  assert.ok(!sameLabel("platform…", "platform"));
  assert.ok(!sameLabel("platfor", "platform"));
});
