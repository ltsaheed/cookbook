import { slackChannel } from "@grok/agent-sdk/channels/slack";

import { feedbackSettings, SLACK_ENV_PREFIX } from "../lib/config.js";
import { collectReply, sendExport } from "../lib/feedback/inbound.js";
import { scoreFromAction } from "../lib/feedback/slack.js";
import { openFeedback } from "../lib/feedback-setup.js";

const { reportChannelIds } = feedbackSettings;

// Feedback only. Every handler returns null, so no Slack text ever starts a model turn.
export default slackChannel({
  envPrefix: SLACK_ENV_PREFIX,
  evalCommands: false,
  engagement: {
    channelPosts: {
      allow: reportChannelIds.length === 0 ? ["*"] : [...reportChannelIds],
      posts: "replies",
    },
  },
  onBlockAction: async (ctx, action) => {
    const score = scoreFromAction(action.actionId);
    if (score !== undefined) {
      await openFeedback(ctx).scoreClicked({
        channelId: action.channelId,
        messageTs: action.messageTs,
        slackUserId: action.userId,
        score,
      });
    }
    return null;
  },
  onDirectMessage: async (ctx, message) => {
    if (!(await sendExport(ctx, message))) {
      await collectReply(message, openFeedback(ctx).directMessage);
    }
    return null;
  },
  onChannelPost: async (ctx, message) => {
    await collectReply(message, openFeedback(ctx).reportReply);
    return null;
  },
  // The channel watch skips a reply that mentions the bot. It arrives here instead.
  onAppMention: async (ctx, message) => {
    await collectReply(message, openFeedback(ctx).reportReply);
    return null;
  },
  onReactionAdded: async (ctx, message) => {
    const slackUserId = message.author?.userId;
    if (message.reaction !== undefined && slackUserId !== undefined) {
      await openFeedback(ctx).reportReaction({
        channelId: message.channelId,
        threadTs: message.threadTs,
        slackUserId,
        reaction: message.reaction.name,
      });
    }
    return null;
  },
});
