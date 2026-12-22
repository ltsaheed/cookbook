import type { IFeedbackSettings } from "./feedback/collect.js";

export const labelPrefix = "cursor-build";

export const sizeCapName = "medium";

export const baseBranchStrategy = "default";

export const techSpecGate = "on";

export const buildSettings: {
  labelPrefix: string;
  sizeCapName: string;
  baseBranchStrategy: string;
  techSpecGate: string;
} = {
  labelPrefix: labelPrefix,
  sizeCapName: sizeCapName,
  baseBranchStrategy: baseBranchStrategy,
  techSpecGate: techSpecGate,
};

/**
 * `owner/name` of the GitHub repositories where pull requests for your tickets are opened. They must
 * share one owner. Used for feedback only.
 */
export const watchedRepos: readonly string[] = ["acme/checkout"];

/** Who to ask for feedback, how often, and who may export it. */
export const feedbackSettings: IFeedbackSettings = {
  enabled: true,
  slackUserIds: {},
  lookupByEmail: true,
  requestContact: true,
  ask: { sampleRate: 1, minGapHours: 24 },
  ignoredLogins: [],
  exportUserIds: [],
};

export function watchesRepo(fullName: string): boolean {
  const wanted = fullName.toLowerCase();
  return watchedRepos.some((repo) => repo.toLowerCase() === wanted);
}
