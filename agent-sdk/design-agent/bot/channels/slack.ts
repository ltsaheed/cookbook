import {
  defaultOnAppMention,
  defaultOnDirectMessage,
  slackChannel,
} from "@grok/agent-sdk/channels/slack";
import { askAboutSlackRequest } from "../lib/ask-for-feedback.js";
import { designConfig } from "../lib/config.js";
import { saveSlackRequester } from "../lib/design-requests.js";
import { readFeedback } from "../lib/feedback/export.js";
import { toJsonl } from "../lib/feedback/record.js";
import { scoreFromAction } from "../lib/feedback/slack.js";
import { openFeedback } from "../lib/feedback-setup.js";

const EXPORT_COMMAND = "export feedback";

export default slackChannel({
  evalCommands: false,
  // Each direct message is its own request, so a new one never continues an older design.
  continuation: "slack.dmthread/v2",
  onAppMention: async (ctx, message) => {
    if (message.author !== undefined) {
      await saveSlackRequester(ctx.host.kv, message, message.author.userId);
    }
    return defaultOnAppMention(ctx, message);
  },
  onDirectMessage: async (ctx, message) => {
    const slackUserId = message.author?.userId;
    if (slackUserId === undefined || message.author?.isBot === true) {
      return null;
    }

    const isExport = message.text.trim().toLowerCase() === EXPORT_COMMAND;
    if (isExport && designConfig.feedback.exportUserIds.includes(slackUserId)) {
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

    const isFeedback = await openFeedback(ctx).replyReceived({
      channelId: message.channelId,
      messageTs: message.threadTs,
      slackUserId,
      ts: message.ts,
      text: message.text,
    });
    if (isFeedback) {
      return null;
    }

    await saveSlackRequester(ctx.host.kv, message, slackUserId);
    return defaultOnDirectMessage(ctx, message);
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
  events: {
    // "*" runs after the default handler, which posts the final reply. A "turn.completed" handler
    // here would replace that default.
    "*": async (event, _channel, ctx) => {
      if (event.type === "turn.completed") {
        const { session, host } = ctx;
        await askAboutSlackRequest({ session, kv: host.kv, feedback: openFeedback(ctx) });
      }
    },
  },
});
