import type { ClassifiedFile, Door } from "./door-policy.js";

/**
 * Split a classified fix into at most two pull requests:
 *
 *   all two-way  ->  PR A (two-way)  onto the failing PR's branch
 *   all one-way  ->  PR B (one-way)  onto the failing PR's branch
 *   mixed        ->  PR A (two-way)  onto the failing PR's branch
 *                    PR B (one-way)  stacked on PR A
 */

export type StackShape = "two-way-only" | "one-way-only" | "stacked";

export type StackPlan = {
  shape: StackShape;
  twoWay: ClassifiedFile[];
  oneWay: ClassifiedFile[];
};

export function planStack(files: readonly ClassifiedFile[]): StackPlan {
  const twoWay = files.filter((file) => file.door === "two-way");
  const oneWay = files.filter((file) => file.door === "one-way");
  if (twoWay.length === 0 && oneWay.length === 0) {
    throw new Error("cannot plan a stack for an empty change");
  }
  const shape: StackShape =
    oneWay.length === 0 ? "two-way-only" : twoWay.length === 0 ? "one-way-only" : "stacked";
  return { shape, twoWay, oneWay };
}

export type FixBranch = { prNumber: number; sha8: string; attempt: number; door: Door };

/** Deterministic, create-only branch name for one door of one attempt. */
export function fixBranchName(prefix: string, branch: FixBranch): string {
  return `${prefix}pr-${branch.prNumber}-${branch.sha8}-a${branch.attempt}-${branch.door}`;
}

export function parseFixBranch(prefix: string, branch: string): FixBranch | undefined {
  if (!branch.startsWith(prefix)) {
    return undefined;
  }

  const match = /^pr-(\d{1,9})-([0-9a-f]{8})-a(\d{1,3})-(two-way|one-way)$/.exec(
    branch.slice(prefix.length),
  );
  if (match === null) {
    return undefined;
  }

  const [, prNumber, sha8, attempt, door] = match;
  if (prNumber === undefined || sha8 === undefined || attempt === undefined) {
    return undefined;
  }

  return {
    prNumber: Number(prNumber),
    sha8,
    attempt: Number(attempt),
    door: door === "two-way" ? "two-way" : "one-way",
  };
}
