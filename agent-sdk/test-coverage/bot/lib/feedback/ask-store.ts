import type { HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";
import { type FeedbackSubject, type FeedbackWork, subjectKey, workSchema } from "./record.js";

const PREFIX = "feedback/v1";

export const askSchema = z.object({
  work: workSchema,
  headline: z.string(),
  slackUserId: z.string(),
  score: z.number().nullable(),
  comments: z.array(z.object({ ts: z.string(), text: z.string() })),
});

const lastAskSchema = z.object({ at: z.string(), channelId: z.string(), ts: z.string() });

/** How far the ask to one person about one piece of work has got. */
const progressSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("contact-requested"), headline: z.string() }),
  /** `contactItem` is the comment that gave the contact, so a redelivery is recognised. */
  z.object({ status: z.literal("sent"), contactItem: z.string().optional() }),
]);

export type Ask = z.infer<typeof askSchema>;
type AskProgress = z.infer<typeof progressSchema>;

/** The part of `IFeedbackDeps` that reads and writes how far each ask has got. */
export interface IAskStore {
  kv: Pick<HostKvApi, "get" | "put">;
  now(): Date;
}

/** Saved before anything is sent: a send that fails halfway must not lead to a second one. */
export async function claimAsk(
  store: IAskStore,
  work: FeedbackWork,
  login: string,
  progress: AskProgress,
): Promise<void> {
  await store.kv.put(progressKey(work.subject, login), progress);
  await store.kv.put(personKey("last-asked", login), store.now().toISOString());
}

export async function readWork(
  store: IAskStore,
  subject: FeedbackSubject,
): Promise<FeedbackWork | undefined> {
  return workSchema.safeParse(await store.kv.get(workKey(subject))).data;
}

export async function readProgress(
  store: IAskStore,
  work: FeedbackWork,
  login: string,
): Promise<AskProgress | undefined> {
  return progressSchema.safeParse(await store.kv.get(progressKey(work.subject, login))).data;
}

export async function readText(store: IAskStore, key: string): Promise<string | undefined> {
  return z.string().safeParse(await store.kv.get(key)).data;
}

export async function readLastAsk(
  store: IAskStore,
  slackUserId: string,
): Promise<z.infer<typeof lastAskSchema> | undefined> {
  return lastAskSchema.safeParse(await store.kv.get(lastAskKey(slackUserId))).data;
}

export function workKey(subject: FeedbackSubject): string {
  return `${PREFIX}/work/${subjectKey(subject)}`;
}

function progressKey(subject: FeedbackSubject, login: string): string {
  return `${PREFIX}/asked/${subjectKey(subject)}/${login.toLowerCase()}`;
}

export function personKey(kind: "lock" | "last-asked" | "slack-user", login: string): string {
  return `${PREFIX}/${kind}/${login.toLowerCase()}`;
}

export function askKey(channelId: string, ts: string): string {
  return `${PREFIX}/ask/${channelId}/${ts}`;
}

export function lastAskKey(slackUserId: string): string {
  return `${PREFIX}/last-ask/${slackUserId}`;
}
