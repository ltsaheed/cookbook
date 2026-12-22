import assert from "node:assert/strict";
import { test } from "node:test";
import { type AgentConfig, agentConfig, effectiveConfigFor } from "../bot/lib/config.js";
import { judgePull, selectPull, settle, triageRun } from "../bot/lib/eligibility.js";
import type { PullRequest, WorkflowRun } from "../bot/lib/github.js";
import { decideGate, type GatePr, summarizeChecks } from "../bot/lib/merge-gate.js";

const CONFIG: AgentConfig = {
  ...agentConfig,
  repos: ["acme/app"],
};

function makeRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 1,
    workflowId: 10,
    name: "CI",
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    headBranch: "feat/foo",
    headSha: "a".repeat(40),
    headRepoFullName: "acme/app",
    actor: { login: "alice", type: "User" },
    triggeringActor: { login: "alice", type: "User" },
    ...overrides,
  };
}

function makePull(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 42,
    state: "open",
    merged: false,
    draft: false,
    title: "Add feature",
    body: "Details",
    headRef: "feat/foo",
    headSha: "a".repeat(40),
    headRepoFullName: "acme/app",
    baseRef: "main",
    baseSha: "b".repeat(40),
    author: { login: "alice", type: "User" },
    ...overrides,
  };
}

test("triageRun distinguishes ignored runs, fix branches, and candidates", () => {
  assert.deepEqual(triageRun(CONFIG, "acme/app", makeRun()), {
    kind: "candidate",
    branch: "feat/foo",
  });
  assert.deepEqual(
    triageRun(CONFIG, "acme/app", makeRun({ headBranch: "ci-fix/pr-42-aaaaaaaa-a1-two-way" })),
    { kind: "fix-branch", branch: "ci-fix/pr-42-aaaaaaaa-a1-two-way" },
  );
  assert.equal(triageRun(CONFIG, "other/repo", makeRun()).kind, "ignore");
  assert.equal(triageRun(CONFIG, "acme/app", makeRun({ headRepoFullName: "fork/app" })).kind, "ignore");
  assert.equal(triageRun(CONFIG, "acme/app", makeRun({ status: "in_progress" })).kind, "ignore");
  assert.equal(triageRun(CONFIG, "acme/app", makeRun({ event: "schedule" })).kind, "ignore");
});

test("selectPull requires a single matching same-repo open PR at the exact SHA", () => {
  const run = makeRun();
  const pr = makePull();

  assert.equal(selectPull("acme/app", run, [pr]).ok, true);
  assert.deepEqual(selectPull("acme/app", run, []), { ok: false, reason: "no-open-pull-request" });
  assert.deepEqual(selectPull("acme/app", run, [pr, makePull({ number: 43 })]), {
    ok: false,
    reason: "ambiguous-pull-request",
  });
  assert.deepEqual(selectPull("acme/app", run, [makePull({ headSha: "c".repeat(40) })]), {
    ok: false,
    reason: "head-moved",
  });
});

test("judgePull allows any same-repo human author by default and honors optional allowedAuthors", () => {
  const run = makeRun();
  const pull = makePull();

  assert.deepEqual(
    judgePull({ config: CONFIG, defaultBranch: "main", run, pull, viewerLogin: "ci-bot" }),
    { eligible: true },
  );

  assert.deepEqual(
    judgePull({
      config: CONFIG,
      defaultBranch: "main",
      run,
      pull: makePull({ headRepoFullName: "outsider/app" }),
      viewerLogin: "ci-bot",
    }),
    { eligible: false, reason: "fork" },
  );

  assert.deepEqual(
    judgePull({
      config: CONFIG,
      defaultBranch: "main",
      run,
      pull: makePull({ author: { login: "dependabot[bot]", type: "Bot" } }),
      viewerLogin: "ci-bot",
    }),
    { eligible: false, reason: "bot-author" },
  );
  assert.deepEqual(
    judgePull({
      config: CONFIG,
      defaultBranch: "main",
      run: makeRun({ triggeringActor: { login: "ci-bot", type: "User" } }),
      pull,
      viewerLogin: "ci-bot",
    }),
    { eligible: false, reason: "self-triggered" },
  );

  const restricted: AgentConfig = { ...CONFIG, allowedAuthors: ["bob"] };
  assert.deepEqual(
    judgePull({ config: restricted, defaultBranch: "main", run, pull, viewerLogin: "ci-bot" }),
    { eligible: false, reason: "author-not-allowlisted" },
  );
  assert.deepEqual(
    judgePull({
      config: restricted,
      defaultBranch: "main",
      run,
      pull: makePull({ author: { login: "BOB", type: "User" } }),
      viewerLogin: "ci-bot",
    }),
    { eligible: true },
  );
});

test("settle ignores other repos, waits on pending runs, and uses latest run per workflow", () => {
  const oldFail = makeRun({ id: 1, workflowId: 10, conclusion: "failure" });
  const rerunPass = makeRun({ id: 2, workflowId: 10, conclusion: "success" });
  const otherRepoFail = makeRun({ id: 3, workflowId: 11, headRepoFullName: "fork/app", conclusion: "failure" });
  assert.deepEqual(settle([oldFail, rerunPass, otherRepoFail], "acme/app", "feat/foo"), {
    state: "no-failures",
  });

  const pending = makeRun({ id: 4, workflowId: 12, status: "in_progress", conclusion: null });
  assert.deepEqual(settle([oldFail, pending], "acme/app", "feat/foo"), { state: "pending" });
});

test("summarizeChecks and decideGate enforce every merge gate invariant", () => {
  assert.equal(
    summarizeChecks({ runs: [], complete: true, status: "none" }),
    "pending",
  );
  assert.equal(
    summarizeChecks({
      runs: [{ status: "completed", conclusion: "success" }],
      complete: false,
      status: "none",
    }),
    "pending",
  );
  assert.equal(
    summarizeChecks({
      runs: [{ status: "completed", conclusion: "success" }],
      complete: true,
      status: "success",
    }),
    "green",
  );
  assert.equal(
    summarizeChecks({
      runs: [{ status: "completed", conclusion: "failure" }],
      complete: true,
      status: "success",
    }),
    "red",
  );

  const greenTwoWay: GatePr = {
    door: "two-way",
    state: "open",
    expectedSha: "f".repeat(40),
    currentSha: "f".repeat(40),
    checks: "green",
    originalWorkflowsGreen: true,
  };
  const baseFailing = { open: true, expectedHeadSha: "a".repeat(40), currentHeadSha: "a".repeat(40) };

  assert.deepEqual(
    decideGate({ autoMergeEnabled: true, failingPr: baseFailing, twoWay: greenTwoWay, retriesLeft: 1 }),
    { kind: "merge", sha: "f".repeat(40) },
  );

  assert.equal(
    decideGate({ autoMergeEnabled: false, failingPr: baseFailing, twoWay: greenTwoWay, retriesLeft: 1 }).kind,
    "await-human",
  );

  assert.equal(
    decideGate({
      autoMergeEnabled: true,
      failingPr: baseFailing,
      twoWay: { ...greenTwoWay, currentSha: "9".repeat(40) },
      retriesLeft: 1,
    }).kind,
    "await-human",
  );

  const greenOneWay: GatePr = { ...greenTwoWay, door: "one-way" };
  assert.equal(
    decideGate({
      autoMergeEnabled: true,
      failingPr: { open: true, expectedHeadSha: "a".repeat(40), currentHeadSha: "m".repeat(40) },
      twoWay: { ...greenTwoWay, state: "merged" },
      oneWay: greenOneWay,
      retriesLeft: 1,
    }).kind,
    "await-human",
  );

  const redTwoWay: GatePr = { ...greenTwoWay, checks: "red", originalWorkflowsGreen: false };
  assert.deepEqual(
    decideGate({ autoMergeEnabled: true, failingPr: baseFailing, twoWay: redTwoWay, retriesLeft: 1 }),
    { kind: "retry" },
  );
  assert.equal(
    decideGate({ autoMergeEnabled: true, failingPr: baseFailing, twoWay: redTwoWay, retriesLeft: 0 }).kind,
    "escalate",
  );
});

test("auto-merge is off by default and can be enabled per repository", () => {
  assert.equal(agentConfig.autoMerge.enabled, false);
  assert.equal(effectiveConfigFor(CONFIG, "acme/app").autoMerge.enabled, false);
  assert.equal(
    effectiveConfigFor({ ...CONFIG, perRepo: { "acme/app": { autoMerge: true } } }, "acme/app").autoMerge.enabled,
    true,
  );
});
