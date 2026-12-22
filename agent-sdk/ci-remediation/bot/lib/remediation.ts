import { effectiveConfigFor } from "./config.js";
import { isFailedConclusion, judgePull, selectPull, settle, triageRun } from "./eligibility.js";
import { pullSubject } from "./feedback/github-events.js";
import { repoFullName, type WorkflowRun } from "./github.js";
import { withLock } from "./lock.js";
import { type CheckState, decideGate, type Decision, type GatePr, summarizeChecks } from "./merge-gate.js";
import {
  afterEvidence,
  attemptBudgetComment,
  awaitingHumanComment,
  escalationComment,
  fixTitle,
  mergedComment,
  type NoFixClassification,
  noFixComment,
  setSection,
  shortSha,
  stackNoteAfterMerge,
  supersededComment,
} from "./pr-body.js";
import { type Deps, type Refusal, refusal } from "./runtime.js";
import { parseFixBranch } from "./split-stack.js";
import {
  type CaseRecord,
  caseKey,
  type FailedRunRecord,
  type FixPr,
  stackPrs,
} from "./state.js";

export type Outcome =
  | { kind: "ignored"; reason: string }
  | { kind: "done"; action: string }
  | { kind: "turn"; record: CaseRecord; title: string; message: string };

function ignored(reason: string): Outcome {
  return { kind: "ignored", reason };
}

export function turnMessage(record: CaseRecord, mode: string, maxRetries: number): string {
  const maxAttempts = maxRetries + 1;
  const lines = [
    `CI failed on pull request #${record.pr.number} in ${repoFullName(record.repo)}.`,
    "",
    `- Failing commit: ${record.headSha}`,
    `- Attempt: ${record.attempt} of ${maxAttempts}`,
    `- Mode: ${mode}`,
  ];
  if (record.previousFix !== undefined) {
    const prs = record.previousFix.prs.map((n) => `#${n}`).join(", ");
    lines.push(
      `- Previous attempt (${prs}) failed its own CI. Read its failure output before launching a new fix.`,
    );
  }
  lines.push(
    "",
    "Call `get_failure` first. Then either call `launch_fix` to delegate a verified fix to a Cursor Cloud Agent, or call `report_no_fix` if no fix should be attempted.",
  );
  return lines.join("\n");
}

function turnOutcome(deps: Deps, record: CaseRecord): Outcome {
  const effective = effectiveConfigFor(deps.config, repoFullName(record.repo));
  return {
    kind: "turn",
    record,
    title: `CI remediation ${repoFullName(record.repo)}#${record.pr.number} (${shortSha(record.headSha)} a${record.attempt})`,
    message: turnMessage(record, effective.mode, effective.limits.maxRetries),
  };
}

export async function handleRunEvent(deps: Deps, runId: number): Promise<Outcome> {
  let run: WorkflowRun;
  try {
    run = await deps.api.getWorkflowRun(runId);
  } catch {
    return ignored("run-not-readable");
  }
  const repo = repoFullName(deps.api.repo);
  const triage = triageRun(deps.config, repo, run);
  switch (triage.kind) {
    case "ignore":
      return ignored(triage.reason);
    case "fix-branch":
      return handleFixBranchRun(deps, triage.branch);
    case "candidate":
      return openCase(deps, run, triage.branch);
    default: {
      const unreachable: never = triage;
      throw new Error(`unhandled triage: ${JSON.stringify(unreachable)}`);
    }
  }
}

async function recordFailedJobs(deps: Deps, runs: readonly WorkflowRun[]): Promise<FailedRunRecord[]> {
  const recorded: FailedRunRecord[] = [];
  for (const run of runs) {
    const jobs = await deps.api.listRunJobs(run.id);
    const failedJobs = jobs
      .filter((job) => isFailedConclusion(job.conclusion))
      .map((job) => job.name);
    recorded.push({ id: run.id, workflowId: run.workflowId, name: run.name, failedJobs });
  }
  return recorded;
}

async function closeSupersededFix(
  deps: Deps,
  record: CaseRecord,
  reason: "retry" | "new-commits",
  /** True when another attempt follows. The author is then asked about that one instead. */
  triesAgain: boolean,
): Promise<void> {
  const body = supersededComment({ reason });
  for (const fix of stackPrs(record.fix)) {
    if (fix.state !== "open") {
      continue;
    }
    if (triesAgain) {
      await deps.feedback.workReplaced(pullSubject(repoFullName(record.repo), fix.number));
    }
    try {
      await deps.api.createComment(fix.number, body);
      await deps.api.updatePull(fix.number, { state: "closed" });
      fix.state = "closed";
    } catch {
      deps.log("close-fix-failed", { pr: fix.number });
    }
  }
}

async function openCase(deps: Deps, run: WorkflowRun, branch: string): Promise<Outcome> {
  const repo = repoFullName(deps.api.repo);
  const effective = effectiveConfigFor(deps.config, repo);
  if (!effective.enabled) {
    return ignored("disabled-by-config");
  }

  const pulls = await deps.api.listPullsByHead(branch);
  const selected = selectPull(repo, run, pulls);
  if (!selected.ok) {
    return ignored(selected.reason);
  }
  const { pull } = selected;

  const [defaultBranch, viewerLogin] = await Promise.all([
    deps.api.getDefaultBranch(),
    deps.api.getViewerLogin(),
  ]);
  const verdict = judgePull({ config: deps.config, defaultBranch, run, pull, viewerLogin });
  if (!verdict.eligible) {
    return ignored(verdict.reason);
  }

  const runsOnSha = await deps.api.listWorkflowRunsForSha(run.headSha);
  const settled = settle(runsOnSha, repo, branch);
  if (settled.state === "pending") {
    return ignored("workflows-pending");
  }

  return withLock(caseKey(deps.api.repo, pull.number), async () => {
    const existing = await deps.store.load(deps.api.repo, pull.number);

    if (settled.state === "no-failures") {
      if (existing !== undefined && existing.headSha !== run.headSha && existing.status === "fix-open") {
        await closeSupersededFix(deps, existing, "new-commits", false);
        existing.status = "superseded";
        await deps.store.save(existing);
        return { kind: "done", action: "superseded-fix-closed" };
      }
      return ignored("no-failures");
    }

    if (existing !== undefined && existing.headSha === run.headSha) {
      if (existing.status === "triaging" && existing.turnLost === true) {
        existing.turnLost = undefined;
        await deps.store.save(existing);
        return turnOutcome(deps, existing);
      }
      return ignored(`already-handled:${existing.status}`);
    }

    if (existing !== undefined && existing.status === "fix-open") {
      await closeSupersededFix(deps, existing, "new-commits", true);
    }

    const priorAttempts = existing?.totalAttempts ?? 0;
    if (priorAttempts >= effective.limits.maxAttemptsPerPr) {
      if (existing !== undefined && existing.budgetNotified !== true) {
        await deps.api.createComment(pull.number, attemptBudgetComment({ attempts: priorAttempts }));
        existing.budgetNotified = true;
        existing.status = "escalated";
        await deps.store.save(existing);
      }
      return ignored("pr-attempt-budget-spent");
    }

    const failedRuns = await recordFailedJobs(deps, settled.failed);
    const now = deps.now().toISOString();
    const record: CaseRecord = {
      version: 2,
      repo: deps.api.repo,
      pr: {
        number: pull.number,
        headRef: pull.headRef,
        baseRef: pull.baseRef,
        baseSha: pull.baseSha,
        author: pull.author?.login ?? "unknown",
      },
      headSha: run.headSha,
      expectedHeadSha: run.headSha,
      failedRuns,
      status: "triaging",
      attempt: 1,
      totalAttempts: priorAttempts + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await deps.store.save(record);
    return turnOutcome(deps, record);
  });
}

async function checksForCommit(
  deps: Deps,
  sha: string,
  failedRuns: readonly FailedRunRecord[],
): Promise<{ checks: CheckState; originalWorkflowsGreen: boolean }> {
  const [checkRuns, status, runs] = await Promise.all([
    deps.api.listCheckRuns(sha),
    deps.api.getCombinedStatus(sha),
    deps.api.listWorkflowRunsForSha(sha),
  ]);
  const repo = repoFullName(deps.api.repo).toLowerCase();
  const sameRepoRuns = runs.filter((run) => run.headRepoFullName?.toLowerCase() === repo);

  const checks = summarizeChecks({
    runs: checkRuns.runs,
    complete: checkRuns.complete,
    status,
  });

  if (checks !== "green") {
    return { checks, originalWorkflowsGreen: false };
  }

  let originalWorkflowsGreen = true;
  for (const failed of failedRuns) {
    const matching = sameRepoRuns.filter(
      (run) => run.workflowId === failed.workflowId && run.status === "completed",
    );
    const latest = matching.sort((a, b) => b.id - a.id)[0];
    if (latest === undefined || latest.conclusion !== "success") {
      originalWorkflowsGreen = false;
      break;
    }
    // When specific jobs failed, every one of them must have actually run and succeeded (not skipped).
    if (failed.failedJobs.length > 0) {
      const jobs = await deps.api.listRunJobs(latest.id);
      const passedNames = new Set(
        jobs.filter((job) => job.conclusion === "success").map((job) => job.name.toLowerCase()),
      );
      if (!failed.failedJobs.every((name) => passedNames.has(name.toLowerCase()))) {
        originalWorkflowsGreen = false;
        break;
      }
    }
  }
  return { checks, originalWorkflowsGreen };
}

type EvaluatedPr = {
  fix: FixPr;
  gate: GatePr;
  body: string | null;
  liveBaseRef: string;
};

async function evaluateFixPr(
  deps: Deps,
  fix: FixPr,
  failedRuns: readonly FailedRunRecord[],
): Promise<EvaluatedPr> {
  const pull = await deps.api.getPull(fix.number);
  const liveState: "open" | "merged" | "closed" = pull.merged
    ? "merged"
    : pull.state === "open"
      ? "open"
      : "closed";
  fix.state = liveState;

  if (liveState !== "open") {
    return {
      fix,
      body: pull.body,
      liveBaseRef: pull.baseRef,
      gate: {
        door: fix.door,
        state: liveState,
        expectedSha: fix.sha,
        currentSha: pull.headSha,
        checks: liveState === "merged" ? "green" : "red",
        originalWorkflowsGreen: liveState === "merged",
      },
    };
  }

  const { checks, originalWorkflowsGreen } = await checksForCommit(deps, pull.headSha, failedRuns);
  return {
    fix,
    body: pull.body,
    liveBaseRef: pull.baseRef,
    gate: {
      door: fix.door,
      state: "open",
      expectedSha: fix.sha,
      currentSha: pull.headSha,
      checks,
      originalWorkflowsGreen,
    },
  };
}

async function refreshAfter(deps: Deps, evaluated: EvaluatedPr | undefined): Promise<void> {
  if (evaluated === undefined || evaluated.gate.state !== "open" || evaluated.body === null) {
    return;
  }
  const status = evaluated.gate.checks;
  if (status === "pending" || evaluated.fix.after === status) {
    return;
  }
  const updated = setSection(
    evaluated.body,
    "after",
    afterEvidence({ kind: status, sha: evaluated.gate.currentSha }),
  );
  if (updated !== evaluated.body) {
    await deps.api.updatePull(evaluated.fix.number, { body: updated });
    evaluated.body = updated;
  }
  evaluated.fix.after = status;
}

function gateKey(decision: Decision, record: CaseRecord): string {
  const detail =
    decision.kind === "await-human" || decision.kind === "escalate"
      ? decision.reason
      : decision.kind === "merge"
        ? decision.sha
        : "";
  return `${record.headSha}:${record.attempt}:${decision.kind}:${detail}`;
}

async function handleFixBranchRun(deps: Deps, branch: string): Promise<Outcome> {
  const repo = repoFullName(deps.api.repo);
  const effective = effectiveConfigFor(deps.config, repo);
  const parsed = parseFixBranch(effective.fixBranchPrefix, branch);
  if (parsed === undefined) {
    return ignored("unknown-fix-branch");
  }

  return withLock(caseKey(deps.api.repo, parsed.prNumber), async () => {
    const record = await deps.store.load(deps.api.repo, parsed.prNumber);
    if (record === undefined) {
      return ignored("no-case-for-fix-branch");
    }
    if (
      record.attempt !== parsed.attempt ||
      shortSha(record.headSha) !== parsed.sha8 ||
      record.status !== "fix-open"
    ) {
      return ignored("stale-fix-branch");
    }
    const stack = record.fix;
    if (stack === undefined || stackPrs(stack).length === 0) {
      return ignored("no-fix-recorded");
    }

    const failing = await deps.api.getPull(record.pr.number);
    const twoWay =
      stack.twoWay === undefined ? undefined : await evaluateFixPr(deps, stack.twoWay, record.failedRuns);
    const oneWay =
      stack.oneWay === undefined ? undefined : await evaluateFixPr(deps, stack.oneWay, record.failedRuns);

    await refreshAfter(deps, twoWay);
    await refreshAfter(deps, oneWay);

    // If a human already merged Part 1 of a stack, retarget Part 2 if GitHub didn't yet.
    if (
      twoWay !== undefined &&
      twoWay.gate.state === "merged" &&
      oneWay !== undefined &&
      oneWay.gate.state === "open" &&
      oneWay.liveBaseRef !== record.pr.headRef
    ) {
      const note = stackNoteAfterMerge({
        failingPr: { number: record.pr.number, headRef: record.pr.headRef },
        twoWayNumber: twoWay.fix.number,
      });
      await deps.api.updatePull(oneWay.fix.number, {
        base: record.pr.headRef,
        ...(oneWay.body === null ? {} : { body: setSection(oneWay.body, "stack", note) }),
      });
      oneWay.fix.baseBranch = record.pr.headRef;
    }

    const retriesLeft = Math.min(
      Math.max(0, effective.limits.maxRetries + 1 - record.attempt),
      Math.max(0, effective.limits.maxAttemptsPerPr - record.totalAttempts),
    );
    const decision = decideGate({
      autoMergeEnabled: effective.enabled && effective.autoMerge.enabled,
      failingPr: {
        open: failing.state === "open",
        expectedHeadSha: record.expectedHeadSha,
        currentHeadSha: failing.headSha,
      },
      twoWay: twoWay?.gate,
      oneWay: oneWay?.gate,
      retriesLeft: effective.enabled ? retriesLeft : 0,
    });

    const key = gateKey(decision, record);
    deps.log("gate", { pr: record.pr.number, decision: decision.kind });

    switch (decision.kind) {
      case "wait":
        await deps.store.save(record);
        return { kind: "done", action: "waiting" };

      case "await-human": {
        if (record.lastGate === key) {
          return { kind: "done", action: "already-notified" };
        }
        const openPrs = stackPrs(record.fix).filter((fix) => fix.state === "open");
        for (const fix of openPrs) {
          await deps.api.requestReviewers(fix.number, [record.pr.author]);
        }
        await deps.api.createComment(
          record.pr.number,
          awaitingHumanComment({
            reason: decision.reason,
            prs: openPrs.map((fix) => ({ number: fix.number, door: fix.door })),
          }),
        );
        record.status = "awaiting-human";
        record.lastGate = key;
        await deps.store.save(record);
        return { kind: "done", action: "awaiting-human" };
      }

      case "merge": {
        const fix = stack.twoWay;
        if (fix === undefined) {
          return { kind: "done", action: "no-two-way-pr" };
        }
        const stacked = stack.oneWay?.state === "open" ? stack.oneWay : undefined;
        const result = await deps.api.mergePull(fix.number, {
          sha: decision.sha,
          // Keep merge commit when Part 2 is stacked so Part 2's diff stays exact.
          method: stacked === undefined ? effective.autoMerge.method : "merge",
          title: fixTitle({
            door: "two-way",
            failedRuns: record.failedRuns,
            prNumber: record.pr.number,
          }),
        });
        if (!result.merged) {
          await deps.api.requestReviewers(fix.number, [record.pr.author]);
          await deps.api.createComment(
            record.pr.number,
            awaitingHumanComment({
              reason: "GitHub refused the merge",
              prs: [{ number: fix.number, door: fix.door }],
            }),
          );
          record.status = "awaiting-human";
          record.lastGate = key;
          await deps.store.save(record);
          return { kind: "done", action: "merge-refused" };
        }

        fix.state = "merged";
        record.expectedHeadSha = result.sha;
        record.lastGate = key;

        if (stacked !== undefined) {
          const note = stackNoteAfterMerge({
            failingPr: { number: record.pr.number, headRef: record.pr.headRef },
            twoWayNumber: fix.number,
          });
          await deps.api.updatePull(stacked.number, {
            base: record.pr.headRef,
            ...(oneWay?.body === null || oneWay?.body === undefined
              ? {}
              : { body: setSection(oneWay.body, "stack", note) }),
          });
          stacked.baseBranch = record.pr.headRef;
          await deps.api.requestReviewers(stacked.number, [record.pr.author]);
          record.status = "awaiting-human";
        } else {
          record.status = "merged";
        }

        await deps.api.createComment(
          record.pr.number,
          mergedComment({ number: fix.number, stackedNumber: stacked?.number }),
        );
        await deps.store.save(record);
        return { kind: "done", action: "merged-two-way" };
      }

      case "retry": {
        const failedPrs = stackPrs(record.fix);
        const top = failedPrs[failedPrs.length - 1];
        const failedRunIds: number[] = [];
        for (const fix of failedPrs) {
          const runs = await deps.api.listWorkflowRunsForSha(fix.sha);
          for (const run of runs) {
            if (isFailedConclusion(run.conclusion)) {
              failedRunIds.push(run.id);
            }
          }
        }
        await closeSupersededFix(deps, record, "retry", true);
        record.previousFix = {
          attempt: record.attempt,
          sha: top?.sha ?? record.headSha,
          prs: failedPrs.map((fix) => fix.number),
          failedRunIds,
        };
        record.attempt += 1;
        record.totalAttempts += 1;
        record.fix = undefined;
        record.cloudAgent = undefined;
        record.lastGate = undefined;
        record.status = "triaging";
        await deps.store.save(record);
        return turnOutcome(deps, record);
      }

      case "escalate": {
        if (record.lastGate === key) {
          return { kind: "done", action: "already-escalated" };
        }
        const openPrs = stackPrs(record.fix).filter((fix) => fix.state === "open");
        for (const fix of openPrs) {
          await deps.api.requestReviewers(fix.number, [record.pr.author]);
        }
        await deps.api.createComment(
          record.pr.number,
          escalationComment({
            reason: decision.reason,
            prs: openPrs.map((fix) => ({ number: fix.number, door: fix.door })),
          }),
        );
        record.status = "escalated";
        record.lastGate = key;
        await deps.store.save(record);
        return { kind: "done", action: "escalated" };
      }

      default: {
        const unreachable: never = decision;
        throw new Error(`unhandled gate decision: ${JSON.stringify(unreachable)}`);
      }
    }
  });
}

export type NoFixReport = {
  classification: NoFixClassification;
  rootCause: string;
  evidence: string;
  suggestion?: string;
};

export async function reportNoFix(
  deps: Deps,
  record: CaseRecord,
  input: NoFixReport,
): Promise<object | Refusal> {
  if (record.status === "no-fix") {
    return { status: "already-reported", message: "The diagnosis is already posted. Stop." };
  }
  if (record.status !== "triaging") {
    return refusal(`This failure is already closed (${record.status}). Stop.`);
  }
  await deps.api.createComment(
    record.pr.number,
    noFixComment({
      headSha: record.headSha,
      classification: input.classification,
      rootCause: input.rootCause,
      evidence: input.evidence,
      suggestion: input.suggestion,
    }),
  );
  record.status = "no-fix";
  await deps.store.save(record);
  deps.log("no-fix", { pr: record.pr.number, classification: input.classification });
  return {
    status: "reported",
    simulated: deps.simulated,
    message: "The diagnosis is posted on the pull request. Stop.",
  };
}

/** Mark a turn that failed to start so the next webhook delivery can retry it. */
export async function abandonTurn(deps: Deps, record: CaseRecord): Promise<void> {
  await withLock(caseKey(record.repo, record.pr.number), async () => {
    const current = await deps.store.load(record.repo, record.pr.number);
    if (
      current === undefined ||
      current.headSha !== record.headSha ||
      current.attempt !== record.attempt ||
      current.status !== "triaging"
    ) {
      return;
    }
    current.turnLost = true;
    await deps.store.save(current);
  });
}
