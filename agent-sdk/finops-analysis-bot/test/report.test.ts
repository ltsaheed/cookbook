import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  previousUtcReportDate,
  priorTrendWindow,
  shortUtcDate,
  trendDays,
} from "../bot/lib/dates.js";
import { renderHighlights } from "../bot/lib/highlights.js";
import { computeReport, type IDailyReport } from "../bot/lib/metrics.js";
import {
  centsToDecimal,
  decimalToCents,
  formatAverageUsd,
  formatShare,
  formatUsd,
} from "../bot/lib/money.js";
import { buildDailyArtifacts, renderReport } from "../bot/lib/pipeline.js";
import { parseSession, parseTurn } from "../bot/lib/rows.js";
import { readSampleFile } from "../bot/lib/sample.js";
import { slackText } from "../bot/lib/slack-text.js";
import { businessLabel, SECTIONS } from "../bot/lib/theme.js";
import { exampleDirectory, exampleEnv, exampleReports } from "../scripts/render-examples.js";
import { threadJson } from "../scripts/run-report.js";

const HIGHLIGHTS = [
  "*FinOps Report - 2026-11-29* (Grok Build, UTC day)",
  "Total spend: $22.15 across 9 turns and 5 sessions",
  "Failed spend: $10.50 (47.4% of total)",
  "Top team: agents $9.50 (42.9% of total)",
  "Top anomaly: ticket T-200 went from in progress to failure, $9.50 over 2 turns",
  "Charts are in this thread.",
].join("\n");

function sampleReport(): IDailyReport {
  const sample = readSampleFile();
  return computeReport({
    reportDate: sample.report_date,
    businessId: sample.business_id,
    source: "sample",
    turns: sample.turns.map(parseTurn),
    sessions: sample.sessions.map(parseSession),
    history: [{ day: "2026-11-27", cents: 152778, failureCents: 100 }],
  });
}

test("money helpers round half up", () => {
  assert.equal(decimalToCents("1.50"), 150);
  assert.equal(decimalToCents("1.005"), 101);
  assert.equal(decimalToCents("0.020"), 2);
  assert.equal(centsToDecimal(5), "0.05");
  assert.equal(centsToDecimal(152778), "1527.78");
  assert.equal(formatUsd(2215), "$22.15");
  assert.equal(formatAverageUsd(2215, 9), "$2.4611");
  assert.equal(formatAverageUsd(2215, 5), "$4.4300");
  assert.equal(formatShare(1050, 2215), "47.4%");
  assert.equal(formatUsd(152778), "$1,527.78");
  assert.equal(formatAverageUsd(123456789, 2), "$617,283.9450");
});

test("schedule date is the previous UTC day", () => {
  assert.equal(previousUtcReportDate(new Date("2026-11-30T20:00:00.000Z")), "2026-11-29");
  assert.equal(previousUtcReportDate(new Date("2026-03-01T00:30:00.000Z")), "2026-02-28");
});

test("the trend covers seven UTC days and ends on the report day", () => {
  const days = trendDays("2026-03-02");
  assert.equal(days.length, 7);
  assert.equal(days[0], "2026-02-24");
  assert.equal(days.at(-1), "2026-03-02");
  assert.deepEqual(priorTrendWindow("2026-03-02"), {
    start: "2026-02-24T00:00:00.000Z",
    end: "2026-03-02T00:00:00.000Z",
  });
  assert.equal(shortUtcDate("2026-03-02"), "Mar 2");
});

test("sample report figures", () => {
  const report = sampleReport();
  assert.equal(report.turnCount, 9);
  assert.equal(report.sessionCount, 5);
  assert.equal(report.turnSpendCents, 2215);
  assert.equal(report.sessionSpendCents, 2215);
  assert.equal(report.highestTurn?.id, "turn_0004");
  assert.equal(report.highestSession?.id, "ses_0002");
  assert.equal(report.failureSpendCents, 1050);
  assert.equal(report.failureSessionSpendCents, 1550);
  assert.equal(report.ticketFailureSpendCents, 1550);
  assert.deepEqual(
    report.tickets.map((row) => row.id),
    ["T-200", "T-400"],
  );
  assert.equal(report.byTeam[0]?.key, "agents");
  assert.equal(report.byTool[0]?.key, "Shell");
  assert.equal(report.byTool[0]?.cents, 38);
  assert.equal(report.byModel[0]?.inputTokens, 12500);
  assert.equal(renderHighlights(report), HIGHLIGHTS);
});

test("the trend fills missing days with zero and takes the report day from its turns", () => {
  const { trend } = sampleReport();
  assert.deepEqual(
    trend.map((day) => day.cents),
    [0, 0, 0, 0, 152778, 0, 2215],
  );
  assert.equal(trend.at(-1)?.failureCents, 1050);
});

test("two renders of one report match, and a changed earlier day changes the hash", () => {
  const report = sampleReport();
  const first = renderReport(report);
  const second = renderReport(report);
  assert.equal(first.reportSha256, second.reportSha256);
  assert.deepEqual(
    first.sections.map((section) => section.id),
    SECTIONS.map((section) => section.id),
  );
  first.sections.forEach((section, index) => {
    assert.ok(section.png.equals(second.sections[index]?.png ?? Buffer.alloc(0)), section.id);
  });
  const trend = report.trend.map((day, index) => (index === 0 ? { ...day, cents: 1 } : day));
  assert.notEqual(renderReport({ ...report, trend }).reportSha256, first.reportSha256);
});

test("the report prints Grok Build for the sample business and never the id", () => {
  const report = sampleReport();
  assert.equal(report.businessId, "cursor");
  assert.equal(businessLabel("cursor"), "Grok Build");
  assert.equal(businessLabel("another-business"), "another-business");
  const rendered = renderReport(report);
  assert.doesNotMatch(rendered.highlights, /cursor/i);
  for (const section of rendered.sections) {
    assert.match(section.svg, /2026-11-29 UTC · Grok Build · Sample data/);
    assert.doesNotMatch(section.svg + section.summary + section.altText, /cursor/i);
  }
});

test("names from rows cannot notify anyone in Slack", () => {
  assert.equal(slackText("<!channel>\n&  ops"), "&lt;!channel&gt; &amp; ops");
});

test("the highlights template refuses an unknown placeholder", () => {
  const report = sampleReport();
  assert.throws(() => renderHighlights(report, "{nope}"), /Unknown highlights placeholder \{nope\}/);
  assert.throws(() => renderHighlights(report, "{turn_spend"), /not part of a placeholder/);
});

test("committed examples match a fresh run", async () => {
  for (const example of exampleReports) {
    const directory = exampleDirectory(example.slug);
    const artifacts = await buildDailyArtifacts(example.date, exampleEnv);
    const read = (name: string): string => fs.readFileSync(path.join(directory, name), "utf8");
    assert.equal(read("highlights.txt"), `${artifacts.highlights}\n`);
    // Compared by SVG hash, because PNG bytes can differ between CPU types.
    assert.equal(read("thread.json"), threadJson(artifacts), example.slug);
    assert.deepEqual(
      fs.readdirSync(directory).sort(),
      [...artifacts.sections.map((section) => section.fileName), "highlights.txt", "thread.json"],
      example.slug,
    );
  }
});

test("the example days cover a busy day and a day with no runs", async () => {
  const busy = await buildDailyArtifacts("2026-11-27", exampleEnv);
  assert.equal(busy.report.turnCount, 48);
  assert.equal(busy.report.sessionCount, 16);
  assert.equal(busy.report.turnSpendCents, 152778);
  assert.match(busy.highlights, /Total spend: \$1,527\.78/);
  const quiet = await buildDailyArtifacts("2026-11-28", exampleEnv);
  assert.equal(quiet.report.turnCount, 0);
  assert.equal(quiet.report.sessionCount, 0);
  assert.match(quiet.highlights, /Top anomaly: none/);
});
