import type { Door } from "./door-policy.js";

/**
 * Pure host-side merge gate.
 *
 * Called when CI finishes on a `ci-fix/*` branch. No model runs on this path,
 * and nothing else in the agent can merge a pull request. Because commits are
 * content-addressed, pinning `currentSha === expectedSha` and
 * `failingPr.currentHeadSha === failingPr.expectedHeadSha` guarantees the
 * merged tree is exactly what `finalize_fix` classified.
 */

export type Decision =
  | { kind: "wait" }
  | { kind: "merge"; sha: string }
  | { kind: "await-human"; reason: string }
  | { kind: "retry" }
  | { kind: "escalate"; reason: string };

export type CheckState = "pending" | "green" | "red";

export type GatePr = {
  door: Door;
  state: "open" | "merged" | "closed";
  expectedSha: string;
  currentSha: string;
  checks: CheckState;
  originalWorkflowsGreen: boolean;
};

export type GateInput = {
  autoMergeEnabled: boolean;
  failingPr: {
    open: boolean;
    expectedHeadSha: string;
    currentHeadSha: string;
  };
  twoWay?: GatePr;
  oneWay?: GatePr;
  retriesLeft: number;
};

function retryOrEscalate(input: GateInput): Decision {
  return input.retriesLeft > 0
    ? { kind: "retry" }
    : { kind: "escalate", reason: "the fix failed its own CI and the retry budget is spent" };
}

export function decideGate(input: GateInput): Decision {
  const { twoWay, oneWay } = input;
  const stack = [twoWay, oneWay].filter((pr): pr is GatePr => pr !== undefined);

  if (stack.length === 0) {
    return { kind: "await-human", reason: "no fix pull request is recorded for this attempt" };
  }
  if (stack.some((pr) => pr.state === "closed")) {
    return { kind: "await-human", reason: "a fix pull request was closed without merging" };
  }
  if (stack.some((pr) => pr.state === "open" && pr.currentSha !== pr.expectedSha)) {
    return { kind: "await-human", reason: "a fix branch changed after it was classified" };
  }
  if (!input.failingPr.open) {
    return { kind: "await-human", reason: "the failing pull request is no longer open" };
  }

  // If a human already merged Part 1 of a stack, Part 2 only needs human review.
  const twoWayMerged = twoWay?.state === "merged";
  if (!twoWayMerged && input.failingPr.currentHeadSha !== input.failingPr.expectedHeadSha) {
    return {
      kind: "await-human",
      reason: "the failing pull request has new commits since the fix was built",
    };
  }

  if (twoWay !== undefined && twoWay.state === "open") {
    if (twoWay.checks === "pending") {
      return { kind: "wait" };
    }
    if (twoWay.checks === "red") {
      if (oneWay === undefined) {
        return retryOrEscalate(input);
      }
      if (oneWay.checks === "pending") {
        return { kind: "wait" };
      }
      if (oneWay.checks === "green") {
        return {
          kind: "await-human",
          reason: "only the full stack passes CI, so the two-way part cannot merge on its own",
        };
      }
      return retryOrEscalate(input);
    }
    if (!twoWay.originalWorkflowsGreen) {
      return {
        kind: "await-human",
        reason: "the jobs that failed did not run and pass on the fix",
      };
    }
    if (!input.autoMergeEnabled) {
      return { kind: "await-human", reason: "CI is green and auto-merge is off" };
    }
    return { kind: "merge", sha: twoWay.expectedSha };
  }

  if (oneWay === undefined || oneWay.state !== "open") {
    return { kind: "wait" };
  }
  if (oneWay.checks === "pending") {
    return { kind: "wait" };
  }
  if (oneWay.checks === "red") {
    if (twoWayMerged) {
      return {
        kind: "escalate",
        reason: "the one-way part fails CI after the two-way part merged",
      };
    }
    return retryOrEscalate(input);
  }
  return { kind: "await-human", reason: "CI is green and a one-way door needs a human to merge" };
}

const PASSING = new Set(["success", "neutral", "skipped"]);

/**
 * Fold GitHub check runs and legacy commit status into one state.
 * Empty checks report `pending` so a fix whose CI never starts never merges.
 */
export function summarizeChecks(input: {
  runs: readonly { status: string; conclusion: string | null }[];
  complete: boolean;
  status: "success" | "pending" | "failure" | "none";
}): CheckState {
  if (input.status === "failure") {
    return "red";
  }
  if (input.runs.some((run) => run.status === "completed" && !PASSING.has(run.conclusion ?? ""))) {
    return "red";
  }
  if (input.runs.length === 0 && input.status === "none") {
    return "pending";
  }
  if (!input.complete || input.status === "pending") {
    return "pending";
  }
  if (input.runs.some((run) => run.status !== "completed")) {
    return "pending";
  }
  return "green";
}
