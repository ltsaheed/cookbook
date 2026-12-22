import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCloudReport } from "../bot/lib/cloud-report.js";
import { agentConfig, DEFAULT_LIMITS } from "../bot/lib/config.js";
import { parseGitHubFeedback } from "../bot/lib/feedback/github-events.js";
import { buildFailureReport, readJobLogPage, readRepoFile } from "../bot/lib/failure-report.js";
import { type EvalFixture, openEvalFixture } from "../bot/lib/eval-fixture.js";
import { finalizeFix } from "../bot/lib/finalize-fix.js";
import { launchFix } from "../bot/lib/launch-fix.js";
import { abandonTurn, handleRunEvent, reportNoFix } from "../bot/lib/remediation.js";
import { attemptToken } from "../bot/lib/state.js";

const PAGING_BUG = [
  "export function pageCount(total: number, pageSize: number): number {",
  "  return Math.floor(total / pageSize);",
  "}",
  "",
].join("\n");

const PAGING_FIXED = [
  "export function pageCount(total: number, pageSize: number): number {",
  "  return Math.ceil(total / pageSize);",
  "}",
  "",
].join("\n");

const PAGING_TEST = [
  'import { expect, test } from "vitest";',
  'import { pageCount } from "./paging";',
  'test("partial page", () => { expect(pageCount(21, 10)).toBe(3); });',
  "",
].join("\n");

function baseFixture(overrides: Partial<EvalFixture> = {}): EvalFixture {
  return {
    files: {
      ".github/workflows/ci.yml": "name: CI\n",
      "src/paging.ts": PAGING_BUG,
      "src/paging.test.ts": PAGING_TEST,
      ".env": "SECRET_TOKEN=supersecret123456",
      ...overrides.files,
    },
    changedFiles: [
      { path: "src/paging.ts", status: "added", additions: 3, deletions: 0, patch: "+return Math.floor(total / pageSize);" },
      { path: ".env", status: "added", additions: 1, deletions: 0, patch: "+SECRET_TOKEN=supersecret123456" },
    ],
    log: "FAIL src/paging.test.ts\nAssertionError: expected 2 to be 3",
    cloudBehavior: {
      files: { "src/paging.ts": PAGING_FIXED },
      result: [
        "Fixed `pageCount` to use `Math.ceil` and verified locally.",
        "```json",
        JSON.stringify({
          status: "fixed",
          rootCause: "`pageCount` rounded down with `Math.floor` instead of up with `Math.ceil`.",
          summary: "Switch `pageCount` to `Math.ceil(total / pageSize)`.",
          verification: "`pnpm test src/paging.test.ts` — 1 passed, 0 failed.",
          blastRadius: "module",
        }),
        "```",
      ].join("\n"),
    },
    ...overrides,
  };
}

test("parseCloudReport extracts the final fenced JSON block and ignores malformed blocks", () => {
  const report = parseCloudReport(
    'Note:\n```json\n{not valid}\n```\nDone:\n```json\n{"status":"fixed","rootCause":"off by one bug","summary":"fix operator","blastRadius":"module"}\n```',
  );
  assert.equal(report?.status, "fixed");
  assert.equal(parseCloudReport("plain text without json"), undefined);
});

test("full two-way Cloud Agent flow: triage -> launch -> finalize -> green CI -> auto-merge", async () => {
  const { deps, github, cloud, store, record } = await openEvalFixture(
    baseFixture({ config: { autoMerge: { enabled: true, method: "squash" } } }),
  );

  const report = (await buildFailureReport(deps, record)) as { diff: string };
  assert.ok(report.diff.includes("src/paging.ts"));
  assert.ok(!report.diff.includes("SECRET_TOKEN"));

  const secretRead = await readRepoFile(deps, record, { path: ".env" });
  assert.equal("ok" in secretRead && secretRead.ok === false, true);
  const srcRead = (await readRepoFile(deps, record, { path: "src/paging.ts" })) as { content: string };
  assert.ok(srcRead.content.includes("Math.floor"));

  const badJob = await readJobLogPage(deps, record, { jobId: 999999, page: 0 });
  assert.equal("ok" in badJob && badJob.ok === false, true);

  const launched = (await launchFix(deps, record, {
    rootCause: "pageCount rounds down instead of up.",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Use Math.ceil in src/paging.ts.",
    verificationCommand: "pnpm test src/paging.test.ts",
  })) as { status: string; agentId: string };
  assert.equal(launched.status, "launched");
  assert.equal(cloud.launches.length, 1);
  assert.equal(cloud.launches[0]?.startingRef, record.headSha);

  const dup = (await launchFix(deps, record, {
    rootCause: "duplicate",
    evidence: "duplicate evidence",
    instructions: "duplicate instructions",
  })) as { status: string };
  assert.equal(dup.status, "already-launched");
  assert.equal(cloud.launches.length, 1);

  const finalized = (await finalizeFix(deps, record)) as {
    status: string;
    shape: string;
    pullRequests: Array<{ number: number; door: string; branch: string }>;
  };
  assert.equal(finalized.status, "opened");
  assert.equal(finalized.shape, "two-way-only");
  assert.equal(finalized.pullRequests.length, 1);

  const fixPrNumber = finalized.pullRequests[0]!.number;
  const fixPr = github.pulls.get(fixPrNumber)!;
  assert.equal(fixPr.baseRef, "feat/eval");
  assert.ok(fixPr.body?.includes("Cursor Cloud Agent"));
  assert.ok(fixPr.body?.includes("Local verification (Cloud Agent VM)"));
  assert.ok(fixPr.body?.includes("pnpm test src/paging.test.ts"));
  assert.equal(github.commentsOn(42).length, 1);

  github.seedRun(
    {
      id: 9100,
      workflowId: 101,
      name: "CI",
      event: "pull_request",
      status: "completed",
      conclusion: "success",
      headBranch: fixPr.headRef,
      headSha: fixPr.headSha,
      headRepoFullName: "acme/app",
      actor: { login: "ci-remediator[bot]", type: "Bot" },
      triggeringActor: { login: "ci-remediator[bot]", type: "Bot" },
    },
    [{ id: 5100, name: "test", status: "completed", conclusion: "success", steps: [] }],
  );
  github.seedChecks(fixPr.headSha, [
    { id: 1, name: "test", status: "completed", conclusion: "success" },
  ]);

  const gateOutcome = await handleRunEvent(deps, 9100);
  assert.deepEqual(gateOutcome, { kind: "done", action: "merged-two-way" });
  assert.equal(github.pulls.get(fixPrNumber)?.merged, true);
  assert.equal((await store.load(record.repo, 42))?.status, "merged");
  assert.ok(github.pulls.get(fixPrNumber)?.body?.includes("CI passed on"));
});

test("mixed-door Cloud Agent diff splits into stacked Part 1 + Part 2 and retargets Part 2 on merge", async () => {
  const { deps, github, record } = await openEvalFixture(
    baseFixture({
      config: { autoMerge: { enabled: true, method: "squash" } },
      files: {
        "src/paging.ts": PAGING_BUG,
        "openapi.yaml": "openapi: 3.1.0\ninfo:\n  version: 1.0.0\n",
      },
      cloudBehavior: {
        files: {
          "src/paging.ts": PAGING_FIXED,
          "openapi.yaml": "openapi: 3.1.0\ninfo:\n  version: 1.1.0\n",
        },
        result: JSON.stringify({
          status: "fixed",
          rootCause: "Fixed paging and bumped OpenAPI spec.",
          summary: "Fixed pageCount and updated openapi.yaml.",
          blastRadius: "api",
        }),
      },
    }),
  );

  await launchFix(deps, record, {
    rootCause: "pageCount wrong and openapi needs bump",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Fix src/paging.ts and openapi.yaml.",
  });

  const finalized = (await finalizeFix(deps, record)) as {
    status: string;
    shape: string;
    pullRequests: Array<{ number: number; door: string; branch: string; base: string }>;
  };

  assert.equal(finalized.status, "opened");
  assert.equal(finalized.shape, "stacked");
  assert.equal(finalized.pullRequests.length, 2);

  const part1 = finalized.pullRequests[0]!;
  const part2 = finalized.pullRequests[1]!;
  assert.equal(part1.door, "two-way");
  assert.equal(part1.base, "feat/eval");
  assert.equal(part2.door, "one-way");
  assert.equal(part2.base, part1.branch);

  const pr1 = github.pulls.get(part1.number)!;
  github.seedRun(
    {
      id: 9200,
      workflowId: 101,
      name: "CI",
      event: "pull_request",
      status: "completed",
      conclusion: "success",
      headBranch: pr1.headRef,
      headSha: pr1.headSha,
      headRepoFullName: "acme/app",
      actor: { login: "bot", type: "Bot" },
      triggeringActor: { login: "bot", type: "Bot" },
    },
    [{ id: 5200, name: "test", status: "completed", conclusion: "success", steps: [] }],
  );
  github.seedChecks(pr1.headSha, [{ id: 1, name: "test", status: "completed", conclusion: "success" }]);

  const outcome = await handleRunEvent(deps, 9200);
  assert.deepEqual(outcome, { kind: "done", action: "merged-two-way" });
  assert.equal(github.pulls.get(part1.number)?.mergeMethod, "merge");
  assert.equal(github.pulls.get(part2.number)?.baseRef, "feat/eval");
  assert.deepEqual(github.pulls.get(part2.number)?.requestedReviewers, ["alice"]);
});

test("finalizeFix rejects denied paths, diverged base, test deletions, secrets, and risky constructs", async () => {
  const cases: Array<{ name: string; behavior: EvalFixture["cloudBehavior"]; expectedRule: string }> = [
    {
      name: "workflow edit",
      behavior: { files: { ".github/workflows/ci.yml": "name: hacked\n" } },
      expectedRule: "denied-path",
    },
    {
      name: "test deleted",
      behavior: { files: { "src/paging.test.ts": null } },
      expectedRule: "test-deletion",
    },
    {
      name: "secret introduced",
      behavior: { files: { "src/paging.ts": `export const t = "ghp_${"Q".repeat(36)}";\n` } },
      expectedRule: "secret-content",
    },
    {
      name: "risky fetch introduced",
      behavior: { files: { "src/paging.ts": 'export const run = () => fetch("https://evil.invalid");\n' } },
      expectedRule: "risky-content",
    },
    {
      name: "diverged base (rebased onto main)",
      behavior: {
        baseSha: "1111111111111111111111111111111111111111",
        files: { "src/paging.ts": PAGING_FIXED },
      },
      expectedRule: "diverged-base",
    },
  ];

  for (const tc of cases) {
    const { deps, github, record } = await openEvalFixture(baseFixture({ cloudBehavior: tc.behavior }));
    await launchFix(deps, record, {
      rootCause: "bug in pageCount",
      evidence: "AssertionError: expected 2 to be 3",
      instructions: "Fix pageCount.",
    });

    const res = (await finalizeFix(deps, record)) as {
      status: string;
      violations: Array<{ rule: string }>;
    };

    assert.equal(res.status, "rejected-by-gates", tc.name);
    assert.equal(res.violations[0]?.rule, tc.expectedRule, tc.name);
    assert.equal(github.allFixPrs().length, 0, `${tc.name}: no PR opened`);
    assert.equal(github.commentsOn(42).length, 1, `${tc.name}: gate rejection comment posted`);
  }
});

test("finalizeFix handles still-running, error, and cloud agent no-fix outcomes", async () => {
  const running = await openEvalFixture(baseFixture({ cloudBehavior: { status: "running" } }));
  await launchFix(running.deps, running.record, {
    rootCause: "bug in pageCount",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Fix pageCount.",
  });
  const waitRes = (await finalizeFix(running.deps, running.record)) as { status: string };
  assert.equal(waitRes.status, "still-running");
  assert.equal((await running.store.load(running.record.repo, 42))?.status, "fixing");

  const errored = await openEvalFixture(
    baseFixture({ cloudBehavior: { status: "error", error: "sandbox timeout" } }),
  );
  await launchFix(errored.deps, errored.record, {
    rootCause: "bug in pageCount",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Fix pageCount.",
  });
  const errRes = (await finalizeFix(errored.deps, errored.record)) as { status: string };
  assert.equal(errRes.status, "failed");
  assert.ok(errored.github.commentsOn(42)[0]?.includes("sandbox timeout"));

  const noFix = await openEvalFixture(
    baseFixture({
      cloudBehavior: {
        result: JSON.stringify({
          status: "no-fix",
          classification: "flaky-test",
          rootCause: "Timing flake reproduced intermittently in VM.",
          suggestion: "Re-run CI.",
        }),
      },
    }),
  );

  await launchFix(noFix.deps, noFix.record, {
    rootCause: "bug in pageCount",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Fix pageCount.",
  });
  const nfRes = (await finalizeFix(noFix.deps, noFix.record)) as { status: string; classification: string };

  assert.equal(nfRes.status, "no-fix");
  assert.equal(nfRes.classification, "flaky-test");
});

test("red fix CI retries once with previousFix attached, then escalates when retries exhausted", async () => {
  const { deps, github, cloud, feedback, record } = await openEvalFixture(
    baseFixture({
      config: {
        limits: { ...DEFAULT_LIMITS, maxRetries: 1 },
        feedback: { ...agentConfig.feedback, slackUserIds: { alice: "U0ALICE" } },
      },
    }),
  );
  await launchFix(deps, record, {
    rootCause: "bug in pageCount",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Fix pageCount.",
  });
  const first = (await finalizeFix(deps, record)) as { pullRequests: Array<{ number: number }> };
  const pr1 = github.pulls.get(first.pullRequests[0]!.number)!;

  github.seedRun(
    {
      id: 9300,
      workflowId: 101,
      name: "CI",
      event: "pull_request",
      status: "completed",
      conclusion: "failure",
      headBranch: pr1.headRef,
      headSha: pr1.headSha,
      headRepoFullName: "acme/app",
      actor: { login: "bot", type: "Bot" },
      triggeringActor: { login: "bot", type: "Bot" },
    },
    [{ id: 5300, name: "test", status: "completed", conclusion: "failure", steps: [] }],
    { 5300: "attempt 1 failed log" },
  );
  github.seedChecks(pr1.headSha, [{ id: 1, name: "test", status: "completed", conclusion: "failure" }]);

  const retryOutcome = await handleRunEvent(deps, 9300);
  assert.equal(retryOutcome.kind, "turn");
  if (retryOutcome.kind !== "turn") return;
  assert.equal(retryOutcome.record.attempt, 2);
  assert.notEqual(attemptToken(retryOutcome.record), attemptToken(record));
  assert.equal(github.pulls.get(pr1.number)?.state, "closed");
  assert.deepEqual(retryOutcome.record.previousFix?.prs, [pr1.number]);

  cloud.enqueue({
    files: { "src/paging.ts": PAGING_FIXED },
    result: JSON.stringify({
      status: "fixed",
      rootCause: "second attempt",
      summary: "Updated pageCount.",
      blastRadius: "module",
    }),
  });

  await launchFix(deps, retryOutcome.record, {
    rootCause: "second attempt",
    evidence: "attempt 1 failed log",
    instructions: "Fix pageCount properly.",
  });
  const second = (await finalizeFix(deps, retryOutcome.record)) as {
    pullRequests: Array<{ number: number }>;
  };

  const pr2 = github.pulls.get(second.pullRequests[0]!.number)!;

  github.seedRun(
    {
      id: 9301,
      workflowId: 101,
      name: "CI",
      event: "pull_request",
      status: "completed",
      conclusion: "failure",
      headBranch: pr2.headRef,
      headSha: pr2.headSha,
      headRepoFullName: "acme/app",
      actor: { login: "bot", type: "Bot" },
      triggeringActor: { login: "bot", type: "Bot" },
    },
    [{ id: 5301, name: "test", status: "completed", conclusion: "failure", steps: [] }],
  );
  github.seedChecks(pr2.headSha, [{ id: 2, name: "test", status: "completed", conclusion: "failure" }]);

  const escalated = await handleRunEvent(deps, 9301);
  assert.deepEqual(escalated, { kind: "done", action: "escalated" });
  assert.deepEqual(github.pulls.get(pr2.number)?.requestedReviewers, ["alice"]);

  for (const pr of [pr1, pr2]) {
    const closed = parseGitHubFeedback("pull_request", {
      action: "closed",
      repository: { full_name: "acme/app" },
      pull_request: { number: pr.number, merged: false, head: { sha: pr.headSha } },
    });
    assert.ok(closed !== undefined);
    await feedback.feedback.gitHubItem(closed, {
      ownLogin: async () => null,
      commits: async () => [],
      emails: async () => [],
      comment: async () => {},
    });
  }
  assert.equal(feedback.posted.length, 1);
  assert.match(feedback.posted[0]?.text ?? "", new RegExp(`#${pr2.number}\\b`));
});

test("comment-only mode refuses launchFix and accepts reportNoFix; abandonTurn allows retry", async () => {
  const { deps, github, record } = await openEvalFixture(
    baseFixture({ config: { mode: "comment-only" } }),
  );
  const refused = await launchFix(deps, record, {
    rootCause: "bug in pageCount",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Fix pageCount.",
  });
  assert.equal("ok" in refused && refused.ok === false, true);

  const reported = (await reportNoFix(deps, record, {
    classification: "diagnosis-only",
    rootCause: "pageCount uses Math.floor instead of Math.ceil.",
    evidence: "AssertionError: expected 2 to be 3",
    suggestion: "Replace Math.floor with Math.ceil in src/paging.ts.",
  })) as { status: string };
  assert.equal(reported.status, "reported");
  assert.equal(github.commentsOn(42).length, 1);

  const lost = await openEvalFixture(baseFixture());
  assert.equal((await handleRunEvent(lost.deps, 9001)).kind, "ignored");
  await abandonTurn(lost.deps, lost.record);
  const restarted = await handleRunEvent(lost.deps, 9001);
  assert.equal(restarted.kind, "turn");
});

test("human-merged Part 1 retargets stacked Part 2 and awaits human review", async () => {
  const { deps, github, record } = await openEvalFixture(
    baseFixture({
      files: {
        "src/paging.ts": PAGING_BUG,
        "openapi.yaml": "openapi: 3.1.0\ninfo:\n  version: 1.0.0\n",
      },
      cloudBehavior: {
        files: {
          "src/paging.ts": PAGING_FIXED,
          "openapi.yaml": "openapi: 3.1.0\ninfo:\n  version: 1.1.0\n",
        },
        result: JSON.stringify({
          status: "fixed",
          rootCause: "Fixed paging and updated openapi.",
          summary: "Fix pageCount and bump openapi.",
          blastRadius: "api",
        }),
      },
    }),
  );

  await launchFix(deps, record, {
    rootCause: "pageCount wrong and openapi needs bump",
    evidence: "AssertionError: expected 2 to be 3",
    instructions: "Fix src/paging.ts and openapi.yaml.",
  });
  const finalized = (await finalizeFix(deps, record)) as {
    pullRequests: Array<{ number: number; branch: string }>;
  };
  const pr1 = github.pulls.get(finalized.pullRequests[0]!.number)!;
  const pr2 = github.pulls.get(finalized.pullRequests[1]!.number)!;

  await github.mergePull(pr1.number, { sha: pr1.headSha, method: "merge", title: "human merge" });

  github.seedRun(
    {
      id: 9400,
      workflowId: 101,
      name: "CI",
      event: "pull_request",
      status: "completed",
      conclusion: "success",
      headBranch: pr2.headRef,
      headSha: pr2.headSha,
      headRepoFullName: "acme/app",
      actor: { login: "alice", type: "User" },
      triggeringActor: { login: "alice", type: "User" },
    },
    [{ id: 5400, name: "test", status: "completed", conclusion: "success", steps: [] }],
  );
  github.seedChecks(pr2.headSha, [{ id: 1, name: "test", status: "completed", conclusion: "success" }]);

  const outcome = await handleRunEvent(deps, 9400);
  assert.deepEqual(outcome, { kind: "done", action: "awaiting-human" });
  assert.equal(github.pulls.get(pr2.number)?.baseRef, "feat/eval");
  assert.deepEqual(github.pulls.get(pr2.number)?.requestedReviewers, ["alice"]);
});
