import type { ArtifactsApi, HostContext } from "@grok/agent-sdk";
import type { SlackMessage } from "@grok/agent-sdk/channels/slack";

import { feedbackSettings } from "../config.js";
import type { IFeedback } from "./collect.js";
import { readFeedback } from "./export.js";
import { toJsonl } from "./record.js";

const EXPORT_COMMAND = "export feedback";

type ReplyMessage = Pick<SlackMessage, "author" | "channelId" | "threadTs" | "ts" | "text">;

/** Pass a message that a person wrote to `store`. Messages from bots are dropped. */
export async function collectReply(
  message: ReplyMessage,
  store: IFeedback["directMessage"],
): Promise<boolean> {
  const slackUserId = message.author?.userId;
  if (slackUserId === undefined || message.author?.isBot === true) {
    return false;
  }
  const { channelId, threadTs, ts, text } = message;
  return store({ channelId, threadTs, ts, slackUserId, text });
}

/** Answer "export feedback" with a file. False when the message is not an allowed export. */
export async function sendExport(
  ctx: { host: Pick<HostContext, "slack">; artifacts: Pick<ArtifactsApi, "page"> },
  message: ReplyMessage,
  exportUserIds: readonly string[] = feedbackSettings.exportUserIds,
): Promise<boolean> {
  const isExport = message.text.trim().toLowerCase() === EXPORT_COMMAND;
  const slackUserId = message.author?.userId;
  if (!isExport || slackUserId === undefined || !exportUserIds.includes(slackUserId)) {
    return false;
  }
  if (ctx.host.slack === undefined) {
    throw new Error("host Slack client is unavailable");
  }

  const records = await readFeedback((page) => ctx.artifacts.page(page));
  const slack = await ctx.host.slack.getClient();
  await slack.filesUploadV2({
    channel_id: message.channelId,
    filename: "feedback.jsonl",
    content: toJsonl(records),
    initial_comment: `${records.length} feedback records.`,
  });
  return true;
}
