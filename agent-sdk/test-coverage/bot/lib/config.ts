import type { IFeedbackSettings } from "./feedback/collect.js";

export const REPOS: readonly string[] = ["owner/repo"];

/** Who to ask for feedback, how often, and who may export it. */
export const FEEDBACK_SETTINGS: IFeedbackSettings = {
  enabled: true,
  slackUserIds: {},
  lookupByEmail: true,
  // Posting the request needs `permissions: "pr-write"` in bot/channels/github.ts.
  requestContact: false,
  ask: { sampleRate: 1, minGapHours: 24 },
  ignoredLogins: [],
  exportUserIds: [],
};

export function watchesRepo(fullName: string): boolean {
  const wanted = fullName.toLowerCase();
  return REPOS.some((repo) => repo.toLowerCase() === wanted);
}
