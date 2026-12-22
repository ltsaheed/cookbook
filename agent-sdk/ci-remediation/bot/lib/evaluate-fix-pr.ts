import { repoFullName } from "./github.js";
import { type CheckState, type GatePr, summarizeChecks } from "./merge-gate.js";
import { afterEvidence, setSection } from "./pr-body.js";
import type { Deps } from "./runtime.js";
import type { FailedRunRecord, FixPr } from "./state.js";

type EvaluatedPr = {
  fix: FixPr;
  gate: GatePr;
  body: string | null;
  liveBaseRef: string;
};

export async function evaluateFixPr(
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

export async function refreshAfter(deps: Deps, evaluated: EvaluatedPr | undefined): Promise<void> {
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
