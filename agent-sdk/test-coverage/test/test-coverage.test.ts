import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HostContext, SendMessageFn } from "@grok/agent-sdk";
import { collectCoverage, runFromTarget, startRun, type CoverageRun } from "../bot/lib/collect.js";
import { inWindow, lookbackMs, windowLabel, youngerThan } from "../bot/lib/window.js";
import { recordCoverageDecision } from "../bot/tools/record_coverage.js";

describe("window", () => {
  it("uses 72h lookback on Mondays for weekday schedules and 24h otherwise", () => {
    const monday = new Date("2026-11-16T10:00:00.000Z"); // Monday
    const tuesday = new Date("2026-11-17T10:00:00.000Z"); // Tuesday

    assert.equal(lookbackMs("weekdays", monday), 72 * 3_600_000);
    assert.equal(lookbackMs("weekdays", tuesday), 24 * 3_600_000);
    assert.equal(lookbackMs("daily", monday), 24 * 3_600_000);
  });

  it("checks whether timestamps fall inside the lookback window", () => {
    const now = new Date("2026-11-19T10:00:00.000Z");
    const lookback = 24 * 3_600_000;

    assert.equal(inWindow("2026-11-18T12:00:00.000Z", now, lookback), true);
    assert.equal(inWindow("2026-11-18T09:59:59.000Z", now, lookback), false);
    assert.equal(inWindow("2026-11-19T10:00:01.000Z", now, lookback), false);
    assert.equal(inWindow(null, now, lookback), false);
    assert.equal(inWindow("not-a-date", now, lookback), false);
  });

  it("checks open PR age against the wait threshold", () => {
    const now = new Date("2026-11-19T10:00:00.000Z");

    assert.equal(youngerThan("2026-11-15T10:00:00.000Z", now, 7), true);
    assert.equal(youngerThan("2026-11-12T10:00:00.000Z", now, 7), false);
    assert.equal(youngerThan("", now, 7), false);
  });

  it("formats ISO window labels", () => {
    const now = new Date("2026-11-19T10:00:00.000Z");
    assert.equal(
      windowLabel(now, 24 * 3_600_000),
      "2026-11-18T10:00:00.000Z/2026-11-19T10:00:00.000Z",
    );
  });
});

describe("collect", () => {
  it("validates targets in runFromTarget", () => {
    assert.equal(runFromTarget(null), undefined);
    assert.equal(runFromTarget({ day: "2026-11-19" }), undefined);
    assert.equal(
      runFromTarget({ day: "2026-11-19", window: "w", prompt: "p", files: { a: 123 } }),
      undefined,
    );

    const valid: CoverageRun = {
      day: "2026-11-19",
      window: "2026-11-18T10:00:00.000Z/2026-11-19T10:00:00.000Z",
      prompt: "Test coverage",
      files: { "run/repos.txt": "owner/repo\n" },
    };
    assert.deepEqual(runFromTarget(valid), valid);
  });

  it("collects ready merges and builds workspace files", async () => {
    const now = new Date("2026-11-19T10:00:00.000Z");
    const host = {
      github: {
        getOctokit: async () => ({
          graphql: async () => ({
            repository: { refs: { nodes: [] } },
            search: {
              issueCount: 1,
              nodes: [
                {
                  number: 18,
                  title: "Reject expired session tokens",
                  url: "https://github.com/owner/repo/pull/18",
                  mergedAt: "2026-11-18T18:00:00.000Z",
                  files: { nodes: [{ path: "src/auth/session.ts" }] },
                },
              ],
            },
          }),
        }),
      },
    } as unknown as HostContext;

    const run = await collectCoverage(host, now);
    assert.equal(run.day, "2026-11-19");
    assert.equal(run.files["run/repos.txt"], "owner/repo\n");
    assert.match(run.files["run/merges.md"] ?? "", /status: ready/);
    assert.match(run.files["run/merges.md"] ?? "", /#18 Reject expired session tokens/);
    assert.match(run.files["run/merges.md"] ?? "", /src\/auth\/session\.ts/);
  });

  it("marks repository waiting when a young cursor/tests- PR is open", async () => {
    const now = new Date("2026-11-19T10:00:00.000Z");
    const host = {
      github: {
        getOctokit: async () => ({
          graphql: async () => ({
            repository: {
              refs: {
                nodes: [
                  {
                    name: "cursor/tests-20261117",
                    associatedPullRequests: {
                      nodes: [{ number: 4, createdAt: "2026-11-17T10:00:00.000Z" }],
                    },
                  },
                ],
              },
            },
            search: { issueCount: 0, nodes: [] },
          }),
        }),
      },
    } as unknown as HostContext;

    const run = await collectCoverage(host, now);
    assert.equal(run.files["run/merges.md"], "## owner/repo\nstatus: waiting\nopen: #4\n");
  });

  it("passes coalescing continuationToken and workspaceFiles in startRun", async () => {
    const calls: Array<{ message: string; options: unknown }> = [];
    const send = (async (message: string, options?: unknown) => {
      calls.push({ message, options });
      return {} as Awaited<ReturnType<SendMessageFn>>;
    }) as SendMessageFn;

    const run: CoverageRun = {
      day: "2026-11-19",
      window: "2026-11-18T10:00:00.000Z/2026-11-19T10:00:00.000Z",
      prompt: "Test coverage",
      files: { "run/repos.txt": "owner/repo\n" },
    };

    await startRun(send, run, null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.message, "Test coverage");
    assert.deepEqual(calls[0]?.options, {
      auth: null,
      title: "Test coverage 2026-11-19",
      continuationToken: "test-coverage:2026-11-19",
      admission: "coalesce",
      workspaceFiles: run.files,
    });
  });
});

describe("record_coverage tool", () => {
  it("records coverage verdicts and emits telemetry attributes", () => {
    const traceAttrs: Array<Record<string, string | number | boolean>> = [];
    const metricAttrs: Array<Record<string, string | number | boolean>> = [];
    const logAttrs: Array<Record<string, string | number | boolean>> = [];

    const result = recordCoverageDecision(
      {
        repo: "owner/repo",
        verdict: "cover",
        area: "auth/session",
        reason: "Cover expired session token rejection on main.",
      },
      {
        session: { purpose: "live" },
        telemetry: {
          setTraceAttributes: (attrs) => traceAttrs.push(attrs),
          setMetricAttributes: (attrs) => metricAttrs.push(attrs),
          setLogAttributes: (attrs) => logAttrs.push(attrs),
        },
      },
    );

    assert.deepEqual(result, {
      recorded: true,
      opened: false,
      verdict: "cover",
      repo: "owner/repo",
    });
    assert.deepEqual(traceAttrs, [{ "coverage.repo": "owner/repo", "coverage.verdict": "cover" }]);
    assert.deepEqual(metricAttrs, [{ "coverage.verdict": "cover" }]);
    assert.deepEqual(logAttrs, [{ "coverage.repo": "owner/repo", "coverage.verdict": "cover" }]);
  });

  it("skips recording when session purpose is eval", () => {
    const traceAttrs: Array<Record<string, string | number | boolean>> = [];
    const metricAttrs: Array<Record<string, string | number | boolean>> = [];
    const logAttrs: Array<Record<string, string | number | boolean>> = [];

    const result = recordCoverageDecision(
      {
        repo: "owner/repo",
        verdict: "skip",
        reason: "no coverage gaps worth a pull request today",
      },
      {
        session: { purpose: "eval" },
        telemetry: {
          setTraceAttributes: (attrs) => traceAttrs.push(attrs),
          setMetricAttributes: (attrs) => metricAttrs.push(attrs),
          setLogAttributes: (attrs) => logAttrs.push(attrs),
        },
      },
    );

    assert.deepEqual(result, {
      recorded: false,
      reason: "eval",
      verdict: "skip",
      repo: "owner/repo",
    });
    assert.deepEqual(traceAttrs, [{ "coverage.repo": "owner/repo", "coverage.verdict": "skip" }]);
    assert.deepEqual(metricAttrs, [{ "coverage.verdict": "skip" }]);
    assert.deepEqual(logAttrs, [{ "coverage.repo": "owner/repo", "coverage.verdict": "skip" }]);
  });
});
