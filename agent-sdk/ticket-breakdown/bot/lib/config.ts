import type { IFeedbackSettings } from "./feedback/collect.js";

interface IAgentConfig {
  /** Who to ask for feedback, how often, and who may export it. */
  feedback: IFeedbackSettings;
}

export const agentConfig: IAgentConfig = {
  feedback: {
    enabled: true,
    slackUserIds: {},
    lookupByEmail: true,
    ticketRoles: ["assignee", "reporter"],
    ask: { sampleRate: 1, minGapHours: 24 },
    watchJiraDays: 14,
    exportUserIds: [],
  },
};
