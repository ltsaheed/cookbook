import { type AgentConfig, watchesRepo } from "./config.js";
import type { Actor, PullRequest, WorkflowRun } from "./github.js";
import { matchesBranch } from "./paths.js";

/**
 * Private-org eligibility rules.
 *
 * Every fact is fetched from the GitHub API rather than trusted from the
 * webhook body:
 * - Same-repository pull request branches only (forks are ignored).
 * - Non-bot human authors and actors only, and never self-triggered runs.
 * - Optional `allowedAuthors` list for phased rollouts; when omitted or empty,
 *   all same-repo human authors are eligible.
 */

export type RunTriage =
  | { kind: "ignore"; reason: string }
  | { kind: "fix-branch"; branch: string }
  | { kind: "candidate"; branch: string };

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

export function isFailedConclusion(conclusion: string | null): boolean {
  return conclusion !== null && FAILED.has(conclusion);
}

export function triageRun(config: AgentConfig, repoFullName: string, run: WorkflowRun): RunTriage {
  if (!watchesRepo(config, repoFullName)) {
    return { kind: "ignore", reason: "repo-not-watched" };
  }
  if (run.status !== "completed") {
    return { kind: "ignore", reason: "run-not-completed" };
  }
  if (run.headRepoFullName?.toLowerCase() !== repoFullName.toLowerCase()) {
    return { kind: "ignore", reason: "fork" };
  }
  if (run.headBranch === null || run.headBranch === "") {
    return { kind: "ignore", reason: "no-head-branch" };
  }

  if (run.headBranch.startsWith(config.fixBranchPrefix)) {
    return run.event === "pull_request" || run.event === "push"
      ? { kind: "fix-branch", branch: run.headBranch }
      : { kind: "ignore", reason: "not-a-pull-request-run" };
  }
  if (run.event !== "pull_request") {
    return { kind: "ignore", reason: "not-a-pull-request-run" };
  }
  if (matchesBranch(run.headBranch, config.protectedBranches)) {
    return { kind: "ignore", reason: "protected-head-branch" };
  }

  return { kind: "candidate", branch: run.headBranch };
}

export type PullSelection = { ok: true; pull: PullRequest } | { ok: false; reason: string };

export function selectPull(
  repoFullName: string,
  run: WorkflowRun,
  pulls: readonly PullRequest[],
): PullSelection {
  const matching = pulls.filter(
    (pull) =>
      pull.state === "open" &&
      pull.headRef === run.headBranch &&
      pull.headRepoFullName?.toLowerCase() === repoFullName.toLowerCase(),
  );
  if (matching.length === 0) {
    return { ok: false, reason: "no-open-pull-request" };
  }
  if (matching.length > 1) {
    return { ok: false, reason: "ambiguous-pull-request" };
  }

  const pull = matching[0] as PullRequest;
  if (pull.headSha !== run.headSha) {
    return { ok: false, reason: "head-moved" };
  }

  return { ok: true, pull };
}

export type PullVerdict = { eligible: true } | { eligible: false; reason: string };

function isBot(actor: Actor | null): boolean {
  return actor === null || actor.type === "Bot" || actor.login.endsWith("[bot]");
}

export function judgePull(input: {
  config: AgentConfig;
  defaultBranch: string;
  run: WorkflowRun;
  pull: PullRequest;
  viewerLogin: string | null;
}): PullVerdict {
  const { config, run, pull } = input;

  if (
    pull.headRepoFullName === null ||
    run.headRepoFullName === null ||
    pull.headRepoFullName.toLowerCase() !== run.headRepoFullName.toLowerCase()
  ) {
    return { eligible: false, reason: "fork" };
  }
  if (pull.draft && !config.includeDrafts) {
    return { eligible: false, reason: "draft" };
  }
  if (pull.headRef === input.defaultBranch) {
    return { eligible: false, reason: "head-is-default-branch" };
  }
  if (matchesBranch(pull.headRef, config.protectedBranches)) {
    return { eligible: false, reason: "protected-head-branch" };
  }
  if (pull.headRef.startsWith(config.fixBranchPrefix)) {
    return { eligible: false, reason: "fix-branch" };
  }

  const self = input.viewerLogin?.toLowerCase();
  const actors = [run.actor, run.triggeringActor];
  if (self !== undefined && actors.some((actor) => actor?.login.toLowerCase() === self)) {
    return { eligible: false, reason: "self-triggered" };
  }
  if (isBot(pull.author)) {
    return { eligible: false, reason: "bot-author" };
  }
  if (actors.some(isBot)) {
    return { eligible: false, reason: "bot-actor" };
  }

  const allowlist = config.allowedAuthors;
  if (allowlist !== undefined && allowlist.length > 0) {
    const author = pull.author?.login.toLowerCase();
    if (author === undefined || !allowlist.some((login) => login.toLowerCase() === author)) {
      return { eligible: false, reason: "author-not-allowlisted" };
    }
  }

  return { eligible: true };
}

export type Settled =
  | { state: "pending" }
  | { state: "no-failures" }
  | { state: "failed"; failed: WorkflowRun[] };

/**
 * Wait until every same-repo `pull_request` workflow on the commit has
 * finished. Keeps only the latest run per `workflowId`, so re-running a failed
 * workflow replaces the older failure.
 */
export function settle(
  runs: readonly WorkflowRun[],
  repoFullName: string,
  headBranch: string,
): Settled {
  const targetRepo = repoFullName.toLowerCase();
  const relevant = runs.filter(
    (run) =>
      run.event === "pull_request" &&
      run.headBranch === headBranch &&
      run.headRepoFullName?.toLowerCase() === targetRepo,
  );

  const latestByWorkflow = new Map<number, WorkflowRun>();
  for (const run of relevant) {
    const existing = latestByWorkflow.get(run.workflowId);
    if (existing === undefined || run.id > existing.id) {
      latestByWorkflow.set(run.workflowId, run);
    }
  }

  const latest = [...latestByWorkflow.values()];
  if (latest.some((run) => run.status !== "completed")) {
    return { state: "pending" };
  }

  const failed = latest.filter((run) => isFailedConclusion(run.conclusion));
  return failed.length === 0 ? { state: "no-failures" } : { state: "failed", failed };
}
