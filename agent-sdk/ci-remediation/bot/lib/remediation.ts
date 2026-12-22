import { effectiveConfigFor } from "./config.js";
import { isFailedConclusion, judgePull, selectPull, settle, triageRun } from "./eligibility.js";
import { handleFixBranchRun } from "./fix-branch-run.js";
import { repoFullName, type WorkflowRun } from "./github.js";
import { withLock } from "./lock.js";
import { ignored, type Outcome, turnOutcome } from "./outcome.js";
import { attemptBudgetComment, type NoFixClassification, noFixComment } from "./pr-body.js";
import { type Deps, type Refusal, refusal } from "./runtime.js";
import { type CaseRecord, caseKey, type FailedRunRecord } from "./state.js";
import { closeSupersededFix } from "./supersede-fix.js";

export type NoFixReport = {
  classification: NoFixClassification;
  rootCause: string;
  evidence: string;
  suggestion?: string;
};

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
