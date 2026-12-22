import { z } from "zod";

export interface ISlackClient {
  token: string;
  fetchFn?: typeof fetch;
}

export interface ISlackMessage {
  channel: string;
  text: string;
}

export interface ISlackThreadImage {
  channel: string;
  threadTs: string;
  fileName: string;
  title: string;
  /** Read by screen readers in place of the image. */
  altText: string;
  comment: string;
  png: Buffer;
}

const ALT_TEXT_MAX_CHARS = 1000;

const statusSchema = z.object({ ok: z.boolean(), error: z.string().optional() });
const messageSchema = z.object({ ts: z.string().min(1) });
const uploadSchema = z.object({ upload_url: z.url(), file_id: z.string().min(1) });

/** Posts a channel message and returns its `ts`, which is the `thread_ts` of its replies. */
export async function postSlackMessage(
  client: ISlackClient,
  message: ISlackMessage,
): Promise<string> {
  const payload = await slackJson(client, "chat.postMessage", {
    channel: message.channel,
    text: message.text,
    unfurl_links: false,
    unfurl_media: false,
  });
  const parsed = messageSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("Slack chat.postMessage did not return a message ts.");
  }
  return parsed.data.ts;
}

/** Uploads one PNG as a reply in the thread, with the comment as the reply text. */
export async function uploadSlackThreadImage(
  client: ISlackClient,
  image: ISlackThreadImage,
): Promise<string> {
  const reserved = uploadSchema.safeParse(
    await slackForm(client, "files.getUploadURLExternal", {
      filename: image.fileName,
      length: String(image.png.length),
      alt_txt: image.altText.slice(0, ALT_TEXT_MAX_CHARS),
    }),
  );
  if (!reserved.success) {
    throw new Error("Slack files.getUploadURLExternal did not return an upload URL.");
  }
  const { upload_url: uploadUrl, file_id: fileId } = reserved.data;
  const uploaded = await (client.fetchFn ?? fetch)(uploadUrl, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: new Uint8Array(image.png),
  });
  if (!uploaded.ok) {
    throw new Error(`Slack file upload failed with HTTP ${uploaded.status}.`);
  }
  await slackJson(client, "files.completeUploadExternal", {
    files: [{ id: fileId, title: image.title }],
    channel_id: image.channel,
    thread_ts: image.threadTs,
    initial_comment: image.comment,
  });
  return fileId;
}

async function slackForm(
  client: ISlackClient,
  method: string,
  fields: Record<string, string>,
): Promise<unknown> {
  return callSlack(client, method, {
    contentType: "application/x-www-form-urlencoded",
    body: new URLSearchParams(fields).toString(),
  });
}

async function slackJson(client: ISlackClient, method: string, body: unknown): Promise<unknown> {
  return callSlack(client, method, {
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(body),
  });
}

async function callSlack(
  client: ISlackClient,
  method: string,
  request: { contentType: string; body: string },
): Promise<unknown> {
  const response = await (client.fetchFn ?? fetch)(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${client.token}`,
      "content-type": request.contentType,
    },
    body: request.body,
  });
  if (!response.ok) {
    throw new Error(`Slack ${method} failed: HTTP ${response.status}.`);
  }
  const payload: unknown = await response.json();
  const status = statusSchema.safeParse(payload);
  if (!status.success || !status.data.ok) {
    throw new Error(`Slack ${method} failed: ${status.data?.error ?? "unexpected response"}.`);
  }
  return payload;
}
