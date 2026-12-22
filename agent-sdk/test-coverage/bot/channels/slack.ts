import { slackChannel } from "@grok/agent-sdk/channels/slack";
import { FEEDBACK_SETTINGS } from "../lib/config.js";
import { readFeedback } from "../lib/feedback/export.js";
import { toJsonl } from "../lib/feedback/record.js";
import { scoreFromAction } from "../lib/feedback/slack.js";
import { openFeedback } from "../lib/feedback-setup.js";

const EXPORT_COMMAND = "export feedback";

// Feedback only. Every handler returns null, so no Slack text ever starts a model turn.
export default slackChannel({
  // The names that `agent-sdk slack create` uses for a project in this folder.
  envPrefix: "TEST_COVERAGE",
  engagement: { mentions: false },
  evalCommands: false,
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
    const slackUserId = message.author?.userId;
    if (slackUserId === undefined || message.author?.isBot === true) {
      return null;
    }

    const isExport = message.text.trim().toLowerCase() === EXPORT_COMMAND;
    if (isExport && FEEDBACK_SETTINGS.exportUserIds.includes(slackUserId)) {
      const records = await readFeedback((page) => ctx.artifacts.page(page));
      const slack = await ctx.host.slack.getClient();
      await slack.filesUploadV2({
        channel_id: message.channelId,
        filename: "feedback.jsonl",
        content: toJsonl(records),
        initial_comment: `${records.length} feedback records.`,
      });
      return null;
    }

    await openFeedback(ctx).replyReceived({
      channelId: message.channelId,
      threadTs: message.threadTs,
      ts: message.ts,
      slackUserId,
      text: message.text,
    });
    return null;
  },
});
