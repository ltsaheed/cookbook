import type { IFeedbackSettings } from "./feedback/collect.js";

export type SeverityFloor = "blocker" | "critical" | "major";

export type SizeCap = "small" | "medium" | "large";

export interface SeverityFloorVocab {
  legacy: readonly string[];
  impacts: readonly string[];
}

export interface SizeLimit {
  files: number;
  lines: number;
}

export const SEVERITY_FLOOR: SeverityFloor = "major";

export const WATCHED_BRANCHES: readonly string[] = ["none"];

export const SIZE_CAP: SizeCap = "large";

export const SKIP_STALE_DEFAULT_BRANCH: boolean = true;

export const CHANGED_FILES_ONLY: boolean = false;

export const MATCH_PRIOR_PRS: boolean = true;

export const ALWAYS_DRAFT: boolean = false;

export const LINK_WORK_ITEMS: boolean = true;

export const REQUEST_AUTHOR_REVIEW: boolean = true;

export const MERGED_PR_COMMENT: boolean = false;

/** Where the issue links in feedback messages point. */
export const SONAR_URL = "https://sonarcloud.io";

/** Who to ask for feedback, how often, and who may export it. */
export const FEEDBACK: IFeedbackSettings = {
  enabled: true,
  slackUserIds: {},
  lookupByEmail: true,
  requestContact: true,
  ask: { sampleRate: 1, minGapHours: 24 },
  // Cursor cloud agents commit as this GitHub user, which is not marked as a bot.
  ignoredLogins: ["cursoragent"],
  exportUserIds: [],
};

export const SEVERITY_FLOORS: Readonly<Record<SeverityFloor, SeverityFloorVocab>> = {
  blocker: { legacy: ["BLOCKER"], impacts: ["BLOCKER"] },
  critical: { legacy: ["BLOCKER", "CRITICAL"], impacts: ["BLOCKER", "HIGH"] },
  major: {
    legacy: ["BLOCKER", "CRITICAL", "MAJOR"],
    impacts: ["BLOCKER", "HIGH", "MEDIUM"],
  },
};

export const SIZE_CAPS: Readonly<Record<SizeCap, SizeLimit>> = {
  small: { files: 5, lines: 150 },
  medium: { files: 10, lines: 250 },
  large: { files: 15, lines: 400 },
};

const UNSET = new Set(["", "none", "-"]);

export function watchedBranches(): readonly string[] {
  return WATCHED_BRANCHES.filter((branch) => !UNSET.has(branch.toLowerCase()));
}

// Writes are approved only for a commit already on the default branch, so the
// watch list is matched to that branch. An empty list watches it. Any other
// name does not start a fix on a different branch.
export function defaultBranchIsWatched(
  defaultBranch: string | undefined,
  branches: readonly string[],
): boolean {
  if (branches.length === 0) {
    return true;
  }
  if (defaultBranch === undefined || defaultBranch === "") {
    return false;
  }
  const name = defaultBranch.toLowerCase();
  return branches.some((branch) => branch.toLowerCase() === name);
}

export function sizeLimit(): SizeLimit {
  return SIZE_CAPS[SIZE_CAP];
}
