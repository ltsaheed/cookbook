import type { HostKvApi, SessionInfo } from "@grok/agent-sdk";
import { z } from "zod";
import type { FeedbackScreen } from "./feedback/record.js";
import { withLock } from "./lock.js";

/** What a Slack session was asked for, kept until its feedback message is sent. */

export type SlackThread = { channelId: string; threadTs: string; teamId?: string };

/** `screen` is the name without a version, so a redraw replaces the earlier version. */
type DrawnScreen = FeedbackScreen & { screen: string };

const PREFIX = "requests/v1";

const drawnSchema = z.array(
  z.object({ screen: z.string(), name: z.string(), version: z.number(), url: z.string() }),
);

/** The Slack thread a session answers in, or undefined when it did not start in Slack. */
export function slackThreadOf(session: Pick<SessionInfo, "auth">): SlackThread | undefined {
  const { auth } = session;
  const channelId = auth?.attributes?.channel_id;
  const threadTs = auth?.attributes?.thread_ts;
  if (auth?.authenticator !== "slack" || !isText(channelId) || !isText(threadTs)) {
    return undefined;
  }

  const teamId = auth.attributes?.team_id;
  return { channelId, threadTs, teamId: isText(teamId) ? teamId : undefined };
}

export async function saveSlackRequester(
  kv: HostKvApi,
  thread: SlackThread,
  slackUserId: string,
): Promise<void> {
  await kv.put(requesterKey(thread), slackUserId);
}

export async function readSlackRequester(
  kv: HostKvApi,
  thread: SlackThread,
): Promise<string | undefined> {
  return readText(kv, requesterKey(thread));
}

/** Remember who added the design label. Null clears it when that was not a person. */
export async function saveLabeller(
  kv: HostKvApi,
  issueKey: string,
  linearUserId: string | null,
): Promise<void> {
  await (linearUserId === null
    ? kv.delete(labellerKey(issueKey))
    : kv.put(labellerKey(issueKey), linearUserId));
}

export async function readLabeller(kv: HostKvApi, issueKey: string): Promise<string | undefined> {
  return readText(kv, labellerKey(issueKey));
}

export async function addDrawnScreen(
  kv: HostKvApi,
  sessionId: string,
  drawn: DrawnScreen,
): Promise<void> {
  const key = drawnKey(sessionId);
  await withLock(key, async () => {
    const earlier = drawnSchema.safeParse(await kv.get(key)).data ?? [];
    await kv.put(key, [...earlier.filter((entry) => entry.screen !== drawn.screen), drawn]);
  });
}

/** Return the screens drawn since the last call, and forget them. */
export async function takeDrawnScreens(
  kv: HostKvApi,
  sessionId: string,
): Promise<FeedbackScreen[]> {
  const key = drawnKey(sessionId);
  return withLock(key, async () => {
    const drawn = drawnSchema.safeParse(await kv.get(key)).data ?? [];
    await kv.delete(key);
    return drawn.map(({ name, version, url }) => ({ name, version, url }));
  });
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

async function readText(kv: HostKvApi, key: string): Promise<string | undefined> {
  return z.string().safeParse(await kv.get(key)).data;
}

function requesterKey(thread: SlackThread): string {
  return `${PREFIX}/slack-requester/${thread.channelId}/${thread.threadTs}`;
}

function labellerKey(issueKey: string): string {
  return `${PREFIX}/labeller/${issueKey}`;
}

function drawnKey(sessionId: string): string {
  return `${PREFIX}/drawn/${sessionId}`;
}
