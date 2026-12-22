import { parseCloudReport } from "./cloud-report.js";
import { effectiveConfigFor } from "./config.js";
import { classifyChange, type Door, type PathPolicy, type Violation } from "./door-policy.js";
import { pullSubject } from "./feedback/github-events.js";
import type { FeedbackWork } from "./feedback/record.js";
import { repoFullName } from "./github.js";
import { inspectCandidateBranch } from "./inspect-branch.js";
import { matchesBranch } from "./paths.js";
import {
  commitMessage,
  escalationComment,
  fixBody,
  type FixNarrative,
  fixOpenedComment,
  fixTitle,
  gatesRejectedComment,
  type NoFixClassification,
  noFixComment,
  setSection,
  shortSha,
  stackNote,
} from "./pr-body.js";
import { pushCommit } from "./push-commit.js";
import { type Deps, type Refusal, refusal } from "./runtime.js";
import { fixBranchName, planStack } from "./split-stack.js";
import { type CaseRecord, describeFixPr, type FixPr, type FixStack, stackPrs } from "./state.js";

export type FinalizeFixInput = {
  oneWayFiles?: string[];
};

const DOORS: readonly Door[] = ["two-way", "one-way"];

/**
 * Deterministic PR gating.
 *
 * When it finishes, `finalizeFix` inspects the Cloud Agent's actual git diff
 * in code, enforces every path/content/size/door gate, splits mixed changes into
 * a two-way / one-way stack, and opens clean `ci-fix/*` PRs targeting the failing
 * PR's branch.
 */
export async function finalizeFix(
  deps: Deps,
  record: CaseRecord,
  input: FinalizeFixInput = {},
): Promise<object | Refusal> {
  if (record.status === "fix-open") {
    return {
      status: "already-finalized",
      pullRequests: stackPrs(record.fix).map(describeFixPr),
      message: "Fix pull request(s) are already open for this attempt. Stop.",
    };
  }
  if (record.status === "no-fix") {
    return { status: "already-reported", message: "A diagnosis was already posted. Stop." };
  }
  if (record.status !== "fixing" || record.cloudAgent === undefined) {
    return refusal(`No Cloud Agent run is active for this attempt (status: ${record.status}). Stop.`);
  }

  const run = record.cloudAgent;
  const agent = await deps.cloud.get(run.id);

  if (agent.status === "creating" || agent.status === "running") {
    return {
      status: "still-running",
      agentId: agent.agentId,
      url: agent.url,
      message: "The Cloud Agent is still running. Wait until it stops before calling finalize_fix again.",
    };
  }

  if (agent.status === "error" || agent.status === "expired" || agent.status === "unknown") {
    const reason =
      agent.error !== undefined && agent.error !== ""
        ? `Cloud Agent stopped (${agent.status}): ${agent.error}`
        : `Cloud Agent stopped with status ${agent.status}`;

    await deps.api.createComment(
      record.pr.number,
      escalationComment({ reason, prs: [], cloudAgentUrl: agent.url }),
    );
    record.status = "escalated";
    await deps.store.save(record);
    deps.log("cloud-agent-failed", { pr: record.pr.number, status: agent.status });

    return {
      status: "failed",
      simulated: deps.simulated,
      reason,
      message: "The Cloud Agent failed and a comment was posted on the pull request. Stop.",
    };
  }

  const report = parseCloudReport(agent.result);
  if (report?.status === "no-fix") {
    return closeAsNoFix(deps, record, {
      classification: report.classification,
      rootCause: report.rootCause,
      evidence: report.evidence ?? run.triageEvidence,
      suggestion: report.suggestion,
      cloudAgentUrl: agent.url,
    });
  }

  const repo = repoFullName(record.repo);
  const effective = effectiveConfigFor(deps.config, repo);
  if (!effective.enabled) {
    return refusal("This repository is disabled in agent config. Nothing was pushed. Stop.");
  }

  const failing = await deps.api.getPull(record.pr.number);
  if (
    failing.state !== "open" ||
    failing.headSha !== record.headSha ||
    failing.headRef !== record.pr.headRef
  ) {
    record.status = "superseded";
    await deps.store.save(record);
    return refusal("The pull request changed while the Cloud Agent was running. Nothing was opened. Stop.");
  }
  if (matchesBranch(record.pr.headRef, effective.protectedBranches)) {
    return refusal("The pull request branch is protected. Nothing was opened. Stop.");
  }

  const branchSha = agent.branch === undefined ? null : await deps.api.getBranchSha(agent.branch);
  if (branchSha === null || branchSha === record.headSha) {
    return closeAsNoFix(deps, record, {
      classification: "unknown",
      rootCause: report?.rootCause ?? run.triageRootCause,
      evidence: run.triageEvidence,
      suggestion: "The Cloud Agent finished without pushing any code changes.",
      cloudAgentUrl: agent.url,
    });
  }

  const comparison = await deps.api.compareCommits(record.headSha, branchSha);
  if (comparison.mergeBaseSha !== record.headSha) {
    const violations: Violation[] = [
      {
        rule: "diverged-base",
        message: "the Cloud Agent branch does not descend cleanly from the failing commit",
      },
    ];

    await deps.api.createComment(
      record.pr.number,
      gatesRejectedComment({ headSha: record.headSha, violations, cloudAgentUrl: agent.url }),
    );
    record.status = "no-fix";
    await deps.store.save(record);

    return {
      status: "rejected-by-gates",
      simulated: deps.simulated,
      violations,
      message: "Cloud Agent branch diverged from the failing commit; nothing was opened. Stop.",
    };
  }

  if (comparison.files.length === 0) {
    return closeAsNoFix(deps, record, {
      classification: "unknown",
      rootCause: report?.rootCause ?? run.triageRootCause,
      evidence: run.triageEvidence,
      suggestion: "The Cloud Agent branch had no diff against the failing commit.",
      cloudAgentUrl: agent.url,
    });
  }

  if (comparison.files.length > effective.limits.maxFiles) {
    const violations: Violation[] = [
      {
        rule: "too-many-files",
        message: `${comparison.files.length} files changed, above the limit of ${effective.limits.maxFiles}`,
      },
    ];

    await deps.api.createComment(
      record.pr.number,
      gatesRejectedComment({ headSha: record.headSha, violations, cloudAgentUrl: agent.url }),
    );
    record.status = "no-fix";
    await deps.store.save(record);

    return {
      status: "rejected-by-gates",
      simulated: deps.simulated,
      violations,
      message: "Cloud Agent changes exceeded the file limit; nothing was opened. Stop.",
    };
  }

  const policy: PathPolicy = {
    denyPaths: effective.denyPaths,
    oneWayPaths: effective.oneWayPaths,
    riskyContent: effective.riskyContent,
  };
  const oneWayHints = new Set<string>(
    [...run.triageOneWayFiles, ...(report?.oneWayFiles ?? []), ...(input.oneWayFiles ?? [])].map(
      (path) => path.toLowerCase(),
    ),
  );

  const inspected = await inspectCandidateBranch({
    deps,
    baseSha: record.headSha,
    branchSha,
    files: comparison.files,
    policy,
    oneWayHints,
  });

  const classification =
    inspected.violations.length > 0
      ? ({ ok: false, violations: inspected.violations } as const)
      : classifyChange(inspected.proposed, policy, effective.limits);

  if (!classification.ok) {
    await deps.api.createComment(
      record.pr.number,
      gatesRejectedComment({
        headSha: record.headSha,
        violations: classification.violations,
        cloudAgentUrl: agent.url,
      }),
    );
    record.status = "no-fix";
    await deps.store.save(record);
    deps.log("gates-rejected", {
      pr: record.pr.number,
      rules: classification.violations.map((v) => v.rule).join(","),
    });

    return {
      status: "rejected-by-gates",
      simulated: deps.simulated,
      violations: classification.violations.slice(0, 20),
      message: "Cloud Agent changes failed the safety gates; no fix PR was opened. Stop.",
    };
  }

  const plan = planStack(classification.files);
  const narrative: FixNarrative = {
    summary: report?.summary ?? "Verified fix produced by Cursor Cloud Agent.",
    rootCause: report?.rootCause ?? run.triageRootCause,
    evidence: run.triageEvidence,
    verification: report?.verification,
    blastRadius: report?.blastRadius ?? "module",
    ramifications: report?.ramifications,
  };
  const failingPr = { number: record.pr.number, headRef: record.pr.headRef };
  const autoMergeEnabled = effective.autoMerge.enabled;

  const stack: FixStack = {};
  let pushed = false;
  let twoWayBody = "";

  try {
    let parentSha = record.headSha;
    let baseBranch = record.pr.headRef;
    for (const door of DOORS) {
      const files = door === "two-way" ? plan.twoWay : plan.oneWay;
      if (files.length === 0) {
        continue;
      }

      const branch = fixBranchName(effective.fixBranchPrefix, {
        prNumber: record.pr.number,
        sha8: shortSha(record.headSha),
        attempt: record.attempt,
        door,
      });

      const writes = files.flatMap((file) => inspected.writes.get(file.path) ?? []);
      const push = await pushCommit(deps.api, {
        parentSha,
        branch,
        message: commitMessage({
          door,
          failedRuns: record.failedRuns,
          prNumber: record.pr.number,
          headSha: record.headSha,
          attempt: record.attempt,
        }),
        writes,
      });

      if (push.status === "branch-exists") {
        if (!pushed) {
          return refusal("Fix pull requests were already created for this attempt. Stop.");
        }
        throw new Error(`fix branch ${branch} already exists`);
      }
      pushed = true;

      const body = fixBody({
        repo: record.repo,
        failingPr,
        headSha: record.headSha,
        failedRuns: record.failedRuns,
        attempt: record.attempt,
        door,
        files,
        narrative,
        cloudAgentUrl: agent.url,
        autoMergeEnabled,
        shape: plan.shape,
        twoWayNumber: stack.twoWay?.number,
      });
      const opened = await deps.api.createPull({
        title: fixTitle({ door, failedRuns: record.failedRuns, prNumber: record.pr.number }),
        head: branch,
        base: baseBranch,
        body,
      });

      const fix: FixPr = {
        number: opened.number,
        branch,
        sha: push.commitSha,
        parentSha,
        baseBranch,
        door,
        files,
        state: "open",
      };

      if (door === "two-way") {
        stack.twoWay = fix;
        twoWayBody = body;
      } else {
        stack.oneWay = fix;
      }

      record.fix = stack;
      record.status = "fix-open";
      await deps.store.save(record);
      await deps.feedback.workOpened({
        run: { id: agent.agentId, url: agent.url },
        subject: pullSubject(repo, fix.number),
        commits: stackPrs(stack).map((opened) => opened.sha),
        ask: feedbackAsk(repo, record, fix.number),
      });

      parentSha = push.commitSha;
      baseBranch = branch;
    }

    if (stack.twoWay !== undefined && stack.oneWay !== undefined) {
      const note = stackNote({
        shape: plan.shape,
        door: "two-way",
        failingPr,
        twoWayNumber: stack.twoWay.number,
        oneWayNumber: stack.oneWay.number,
      });
      await deps.api.updatePull(stack.twoWay.number, { body: setSection(twoWayBody, "stack", note) });
    }
  } catch (error) {
    deps.log("finalize-failed", {
      pr: record.pr.number,
      error: error instanceof Error ? error.name : "unknown",
    });
    record.fix = stack;
    record.status = "escalated";
    await deps.store.save(record);

    const reason = "a fix branch was pushed but its pull request could not be completed";
    try {
      await deps.api.createComment(
        record.pr.number,
        escalationComment({
          reason,
          prs: stackPrs(stack).map((fix) => ({ number: fix.number, door: fix.door })),
          cloudAgentUrl: agent.url,
        }),
      );
    } catch {
      deps.log("escalation-comment-failed", { pr: record.pr.number });
    }

    return refusal("GitHub rejected part of the PR creation. A person has been notified. Stop.");
  }

  const prs = stackPrs(stack);
  await deps.api.createComment(
    record.pr.number,
    fixOpenedComment({
      headSha: record.headSha,
      attempt: record.attempt,
      prs: prs.map((fix) => ({ number: fix.number, door: fix.door })),
      autoMergeEnabled,
      cloudAgentUrl: agent.url,
    }),
  );
  deps.log("fix-opened", { pr: record.pr.number, shape: plan.shape });

  return {
    status: "opened",
    simulated: deps.simulated,
    shape: plan.shape,
    pullRequests: prs.map(describeFixPr),
    message:
      "Fix pull request(s) are open against the failing PR branch. Host code will handle merge or review once CI finishes. Stop.",
  };
}

async function closeAsNoFix(
  deps: Deps,
  record: CaseRecord,
  input: {
    classification: NoFixClassification;
    rootCause: string;
    evidence: string;
    suggestion?: string;
    cloudAgentUrl?: string;
  },
): Promise<object> {
  await deps.api.createComment(
    record.pr.number,
    noFixComment({
      headSha: record.headSha,
      classification: input.classification,
      rootCause: input.rootCause,
      evidence: input.evidence,
      suggestion: input.suggestion,
      cloudAgentUrl: input.cloudAgentUrl,
    }),
  );

  record.status = "no-fix";
  await deps.store.save(record);
  deps.log("no-fix", { pr: record.pr.number, classification: input.classification });

  return {
    status: "no-fix",
    simulated: deps.simulated,
    classification: input.classification,
    message: "Diagnosis posted on the pull request; no fix PR was opened. Stop.",
  };
}

/** The author of the pull request that failed is asked about the fix once it merges or closes. */
function feedbackAsk(repo: string, record: CaseRecord, fixNumber: number): FeedbackWork["ask"] {
  const failing = record.pr.number;
  const link = (number: number, label: string): string =>
    `<https://github.com/${repo}/pull/${number}|${label}>`;
  return {
    login: record.pr.author,
    emailsFrom: failing,
    headline: `The CI remediation agent opened ${link(fixNumber, `${repo}#${fixNumber}`)} to fix CI on your pull request ${link(failing, `#${failing}`)}.`,
  };
}
