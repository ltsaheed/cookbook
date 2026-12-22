import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { longUtcDate, previousUtcReportDate, utcDayWindow } from "../bot/lib/dates.js";
import { renderHighlights } from "../bot/lib/highlights.js";
import { decimalToCents, formatAverageUsd, formatShare, formatUsd } from "../bot/lib/money.js";
import { computeReport } from "../bot/lib/metrics.js";
import { buildDailyArtifacts } from "../bot/lib/pipeline.js";
import { renderPdf } from "../bot/lib/pdf.js";
import { parseSession, parseTurn } from "../bot/lib/rows.js";
import { readSampleFile } from "../bot/lib/sample.js";
import { postReportToSlack } from "../bot/lib/slack.js";
import { businessLabel, sections, theme } from "../bot/lib/theme.js";
import { exampleDirectory, exampleEnv, exampleReports } from "../scripts/render-examples.js";

const sampleEnv: NodeJS.ProcessEnv = {
  FINOPS_ANALYSIS_BOT_DATA_SOURCE: "sample",
  FINOPS_ANALYSIS_BOT_BUSINESS_ID: "cursor",
  FINOPS_ANALYSIS_BOT_DELIVERY: "file",
  FINOPS_ANALYSIS_BOT_TIMEZONE: "UTC",
};

const HIGHLIGHTS = [
  "FinOps daily · 2026-11-29 UTC · Grok Build",
  "Turns 9 · sessions 5",
  "Turn spend $22.15 · avg turn $2.4611 · avg session $4.4300",
  "Highest turn turn_0004 $6.50 (grok-4.7)",
  "Highest session ses_0002 $9.50",
  "Turn failures $10.50 (47.4% of turn spend)",
  "Top team agents $9.50",
  "In-progress to failure $15.50 across 2 tickets",
  "PDF attached.",
].join("\n");

function sampleReport() {
  const sample = readSampleFile();
  const window = utcDayWindow(sample.report_date);
  return computeReport({
    reportDate: sample.report_date,
    businessId: sample.business_id,
    source: "sample",
    windowStart: window.start,
    windowEnd: window.end,
    turns: sample.turns.map(parseTurn),
    sessions: sample.sessions.map(parseSession),
  });
}

test("money helpers round half up", () => {
  assert.equal(decimalToCents("1.50"), 150);
  assert.equal(decimalToCents("1.005"), 101);
  assert.equal(decimalToCents("0.020"), 2);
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
  assert.deepEqual(report.tickets.map((row) => row.id), ["T-200", "T-400"]);
  assert.equal(report.byTeam[0]?.key, "agents");
  assert.equal(report.byTool[0]?.key, "Shell");
  assert.equal(report.byTool[0]?.cents, 38);
  assert.equal(report.byModel[0]?.inputTokens, 12500);
  assert.equal(renderHighlights(report), HIGHLIGHTS);
});

test("two PDF renders match and follow the section order", async () => {
  const report = sampleReport();
  const first = await renderPdf(report);
  const second = await renderPdf(report);
  assert.ok(first.pdf.equals(second.pdf));
  assert.ok(first.pdf.length > 1000);
  const text = first.lines.join("\n");
  let from = -1;
  for (const section of sections) {
    const at = text.indexOf(section.title, from + 1);
    assert.ok(at > from, section.title);
    from = at;
  }
  const committed = fs.readFileSync(path.join(exampleDirectory("standard-day"), "report.pdf"));
  assert.ok(first.pdf.equals(committed));
  const highlights = fs.readFileSync(path.join(exampleDirectory("standard-day"), "highlights.txt"), "utf8");
  assert.equal(highlights, `${HIGHLIGHTS}\n`);
});

test("the cover leads with the day's results and lists every section", async () => {
  const rendered = await renderPdf(sampleReport());
  const cover = rendered.lines.slice(0, rendered.lines.indexOf("SECTION 01"));
  assert.equal(longUtcDate("2026-11-29"), "Sunday, 29 November 2026");
  for (const expected of [
    theme.coverTitle,
    "Sunday, 29 November 2026",
    "Results for the day",
    "$22.15",
    "$2.4611",
    "$4.4300",
    "47.4% of turn spend, 2 turns",
    "2 tickets",
    "turn_0004, grok-4.7",
    "ses_0002, grok-4.7",
    "Where the spend went",
  ]) {
    assert.ok(cover.includes(expected), expected);
  }
  const contents = rendered.lines.slice(rendered.lines.indexOf("Contents"));
  for (const section of sections) {
    assert.ok(contents.includes(section.title), section.title);
  }
});

test("the report prints Grok Build for the sample business and never the id or the old name", async () => {
  const report = sampleReport();
  assert.equal(report.businessId, "cursor");
  assert.equal(businessLabel("cursor"), "Grok Build");
  assert.equal(businessLabel("another-business"), "another-business");
  assert.equal(theme.title, "Grok Build FinOps Daily Report");
  assert.equal(theme.coverTitle, "Grok Build FinOps");
  const rendered = await renderPdf(report);
  for (const expected of [
    "Grok Build FinOps",
    "Grok Build FinOps Daily Report",
    "2026-11-29 UTC  |  Grok Build",
    "Grok Build  |  2026-11-29 UTC  |  Source: Sample data",
  ]) {
    assert.ok(rendered.lines.includes(expected), expected);
  }
  assert.deepEqual(
    rendered.lines.filter((line) => /cursor/i.test(line)),
    [],
  );
  const source = rendered.pdf.toString("latin1");
  assert.ok(source.includes("(Grok Build FinOps daily 2026-11-29)"));
  assert.ok(source.includes("(Grok Build 2026-11-29)"));
  assert.doesNotMatch(source, /cursor/i);
  assert.doesNotMatch(renderHighlights(report), /cursor/i);
});

test("every page has a text header with no logo and a numbered footer", async () => {
  const rendered = await renderPdf(sampleReport());
  assert.equal(rendered.pageCount, 4);
  const count = (value: string): number => rendered.lines.filter((line) => line === value).length;
  assert.equal(count(theme.title), rendered.pageCount);
  for (let page = 1; page <= rendered.pageCount; page += 1) {
    assert.equal(count(`Page ${page} of ${rendered.pageCount}`), 1);
  }
  assert.equal(outlineCount(rendered.pdf), 0);
});

test("committed example reports match a fresh run", async () => {
  for (const example of exampleReports) {
    const directory = exampleDirectory(example.slug);
    const artifacts = await buildDailyArtifacts(example.date, exampleEnv);
    assert.ok(artifacts.pdf.equals(fs.readFileSync(path.join(directory, "report.pdf"))), example.slug);
    assert.equal(fs.readFileSync(path.join(directory, "highlights.txt"), "utf8"), `${artifacts.highlights}\n`);
    const pages = fs.readdirSync(directory).filter((name) => /^page-\d+\.png$/.test(name));
    assert.equal(pages.length, artifacts.pageCount, example.slug);
    assert.equal(outlineCount(artifacts.pdf), 0, example.slug);
  }
});

test("the example days cover a busy day and a day with no runs", async () => {
  const busy = await buildDailyArtifacts("2026-11-27", exampleEnv);
  assert.equal(busy.report.turnCount, 48);
  assert.equal(busy.report.sessionCount, 16);
  assert.equal(busy.report.turnSpendCents, 152778);
  assert.match(busy.highlights, /Turn spend \$1,527\.78/);
  const quiet = await buildDailyArtifacts("2026-11-28", exampleEnv);
  assert.equal(quiet.report.turnCount, 0);
  assert.equal(quiet.report.sessionCount, 0);
});

test("script pipeline matches the in-memory report", async () => {
  const direct = sampleReport();
  const artifacts = await buildDailyArtifacts("2026-11-29", sampleEnv);
  const rendered = await renderPdf(direct);
  assert.ok(artifacts.pdf.equals(rendered.pdf));
  assert.equal(artifacts.highlights, HIGHLIGHTS);
  assert.equal(artifacts.report.turnSpendCents, direct.turnSpendCents);
});

test("an empty day is stable", async () => {
  const window = utcDayWindow("2026-11-28");
  const report = computeReport({
    reportDate: "2026-11-28",
    businessId: "cursor",
    source: "sample",
    windowStart: window.start,
    windowEnd: window.end,
    turns: [],
    sessions: [],
  });
  const first = await renderPdf(report);
  const second = await renderPdf(report);
  assert.ok(first.pdf.equals(second.pdf));
  assert.match(renderHighlights(report), /Highest turn none \$0\.00 \(none\)/);
});

test("Slack post sends the PDF bytes and the highlights template", async () => {
  const pdf = Buffer.from("pdf-bytes");
  const calls: { url: string; body: string }[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    const raw = init?.body;
    const body =
      typeof raw === "string"
        ? raw
        : raw instanceof URLSearchParams
          ? raw.toString()
          : raw instanceof Uint8Array
            ? Buffer.from(raw).toString("utf8")
            : "";
    calls.push({ url, body });
    if (url.endsWith("files.getUploadURLExternal")) {
      return json({ ok: true, upload_url: "https://files.slack.com/upload/v1/abc", file_id: "F123" });
    }
    if (url.startsWith("https://files.slack.com/")) {
      return new Response("", { status: 200 });
    }
    return json({ ok: true });
  };
  const posted = await postReportToSlack({
    token: "xoxb-test",
    channel: "C0123ABCDEF",
    filename: "grok-build-finops-2026-11-29.pdf",
    title: "Grok Build FinOps daily 2026-11-29",
    pdf,
    comment: HIGHLIGHTS,
    fetchFn,
  });
  assert.equal(posted.fileId, "F123");
  assert.equal(calls[1]?.body, "pdf-bytes");
  assert.match(calls[2]?.body ?? "", /PDF attached\./);
  assert.equal(JSON.parse(calls[2]?.body ?? "{}").initial_comment, HIGHLIGHTS);
  assert.equal(JSON.parse(calls[2]?.body ?? "{}").channel_id, "C0123ABCDEF");
});

/** The report draws only text and rectangles, so any path move is artwork such as a logo. The PDF is uncompressed. */
function outlineCount(pdf: Buffer): number {
  return pdf.toString("latin1").match(/^-?[\d.]+ -?[\d.]+ m$/gm)?.length ?? 0;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}
