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
