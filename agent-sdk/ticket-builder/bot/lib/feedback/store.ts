import type { HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";
import {
  claimSchema,
  type FeedbackClaim,
  type FeedbackWork,
  type PullSubject,
  subjectKey,
  type TicketSubject,
  workSchema,
} from "./record.js";

/** Keys and formats of everything the feedback feature keeps in the key-value store. */

type TicketRef = Pick<TicketSubject, "tracker" | "key">;

interface IStore {
  kv: Pick<HostKvApi, "get">;
}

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
export type AskProgress = z.infer<typeof progressSchema>;

export async function readClaim(
  deps: IStore,
  ticket: TicketRef,
): Promise<FeedbackClaim | undefined> {
  return claimSchema.safeParse(await deps.kv.get(claimKey(ticket))).data;
}

export async function readWork(
  deps: IStore,
  subject: PullSubject,
): Promise<FeedbackWork | undefined> {
  return workSchema.safeParse(await deps.kv.get(workKey(subject))).data;
}

export async function readProgress(
  deps: IStore,
  work: FeedbackWork,
  login: string,
): Promise<AskProgress | undefined> {
  return progressSchema.safeParse(await deps.kv.get(progressKey(work.subject, login))).data;
}

export async function readText(deps: IStore, key: string): Promise<string | undefined> {
  return z.string().safeParse(await deps.kv.get(key)).data;
}

export async function readLastAsk(
  deps: IStore,
  slackUserId: string,
): Promise<z.infer<typeof lastAskSchema> | undefined> {
  return lastAskSchema.safeParse(await deps.kv.get(lastAskKey(slackUserId))).data;
}

export function claimKey(ticket: TicketRef): string {
  return `${PREFIX}/claim/${subjectKey({ type: "ticket", ...ticket })}`;
}

export function workKey(subject: PullSubject): string {
  return `${PREFIX}/work/${subjectKey(subject)}`;
}

export function progressKey(subject: PullSubject, login: string): string {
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
