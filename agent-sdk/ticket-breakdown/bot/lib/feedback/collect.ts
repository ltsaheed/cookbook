import type { HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";
import type { Breakdown } from "../breakdown.js";
import type { IJiraReader, IJiraTicket } from "../jira.js";
import { withLock } from "../lock.js";
import { type AskDecision, askSample, decideAsk, type IAskSettings } from "./ask-policy.js";
import { jiraSignals } from "./jira-signals.js";
import { findSlackUser, type IAskCandidate, type IPersonSettings, redactEmails } from "./person.js";
import { type FeedbackRecord, type FeedbackWork, workId, workSchema } from "./record.js";
import { askMessage, type ISlackClient } from "./slack.js";

const PREFIX = "feedback/v1";
const WATCHED_KEY = `${PREFIX}/watched`;
const MAX_COMMENT_CHARS = 4_000;
const DAY_MS = 86_400_000;

const askSchema = z.object({
  work: workSchema,
  slackUserId: z.string(),
  score: z.number().nullable(),
  comments: z.array(z.object({ ts: z.string(), text: z.string() })),
});

const watchedSchema = z.array(z.string());

type Ask = z.infer<typeof askSchema>;

export interface IFeedbackSettings extends IPersonSettings {
  /** False sends no messages and stores no records. */
  enabled: boolean;
  /** People on the parent ticket to ask, in order, when the requester is not found on Slack. */
  ticketRoles: readonly ("assignee" | "reporter")[];
  ask: IAskSettings;
  /** How long to check Jira for comments and created tickets after a breakdown. */
  watchJiraDays: number;
  /** Slack member IDs that may download every record by sending "export feedback". */
  exportUserIds: readonly string[];
}

export interface IFeedbackDeps {
  agentName: string;
  agentVersion(): Promise<string>;
  settings: IFeedbackSettings;
  kv: Pick<HostKvApi, "get" | "put">;
  jira: IJiraReader;
  slack(): Promise<ISlackClient>;
  /** Store a record. A record with the same ID must be replaced. */
  save(record: FeedbackRecord): Promise<void>;
  /** Remove secrets and unsafe characters from text a person wrote. */
  clean(text: string): string;
  now(): Date;
  log(event: string, fields?: Record<string, string | number | boolean | undefined>): void;
}

export type AskResult =
  | "asked"
  | "disabled"
  | "no-slack-user"
  | "failed"
  | Extract<AskDecision, { ask: false }>["reason"];

interface IDelivery {
  sessionId: string;
  /** Who started the session, when the channel knows. */
  requester: IAskCandidate | undefined;
  breakdown: Breakdown;
}

export interface IFeedback {
  /** Remember a breakdown and ask one person about it, if the policy allows. Never throws. */
  breakdownDelivered(delivery: IDelivery): Promise<AskResult>;
  /** Store a score clicked in Slack. False when the click does not answer an ask. */
  scoreClicked(input: {
    channelId: string;
    messageTs: string;
    slackUserId: string;
    score: number;
  }): Promise<boolean>;
  /** Store a reply in the thread of an ask. False for any other message. */
  replyReceived(input: {
    channelId: string;
    threadTs: string;
    ts: string;
    slackUserId: string;
    text: string;
  }): Promise<boolean>;
  /** Store what people did in Jira after recent breakdowns. */
  checkJira(): Promise<void>;
}

export function createFeedback(deps: IFeedbackDeps): IFeedback {
  return {
    async breakdownDelivered(delivery) {
      const parent = delivery.breakdown.parent.key;
      let result: AskResult;
      try {
        result = deps.settings.enabled ? await trackAndAsk(deps, delivery) : "disabled";
      } catch (error) {
        result = "failed";
        deps.log("feedback-ask-failed", { parent, error: reason(error) });
      }
      deps.log("feedback-ask", { parent, result });
      return result;
    },

    async scoreClicked({ channelId, messageTs, slackUserId, score }) {
      return answerAsk(deps, { channelId, messageTs, slackUserId }, (ask) => ({ ...ask, score }));
    },

    async replyReceived({ channelId, threadTs, ts, slackUserId, text }) {
      const comment = { ts, text: cleanComment(deps, text) };
      if (comment.text === "") {
        return false;
      }
      return answerAsk(deps, { channelId, messageTs: threadTs, slackUserId }, (ask) => ({
        ...ask,
        comments: [...ask.comments.filter((earlier) => earlier.ts !== ts), comment],
      }));
    },

    async checkJira() {
      if (!deps.settings.enabled) {
        return;
      }
      for (const id of await readWatched(deps)) {
        await checkWork(deps, id);
      }
    },
  };
}

async function trackAndAsk(deps: IFeedbackDeps, delivery: IDelivery): Promise<AskResult> {
  const ticket = await readTicket(deps, delivery.breakdown.parent.key);
  const work = await toWork(deps, delivery, ticket);
  await deps.kv.put(workKey(workId(work)), work);
  await updateWatched(deps, (ids) => [...new Set([...ids, workId(work)])]);

  const people = deps.settings.ticketRoles.map((role) => ticket?.[role]);
  const candidates = [delivery.requester, ...people].filter((person) => person !== undefined);
  const slack = await deps.slack();
  const slackUserId = await findSlackUser(slack, deps.settings, candidates);
  if (slackUserId === undefined) {
    return "no-slack-user";
  }

  return withLock(lastAskedKey(slackUserId), () => askOnce(deps, slack, work, slackUserId));
}

/** Jira adds the link and the people. Without it, the requester can still be asked. */
async function readTicket(deps: IFeedbackDeps, key: string): Promise<IJiraTicket | undefined> {
  try {
    return await deps.jira.readTicket(key);
  } catch (error) {
    deps.log("feedback-jira-failed", { parent: key, error: reason(error) });
    return undefined;
  }
}

async function toWork(
  deps: IFeedbackDeps,
  { sessionId, breakdown }: IDelivery,
  ticket: IJiraTicket | undefined,
): Promise<FeedbackWork> {
  const { parent } = breakdown;
  const browseUrl = (key: string): string | null =>
    ticket === undefined ? null : `${ticket.siteUrl}/browse/${key}`;

  return {
    agent: { name: deps.agentName, version: await deps.agentVersion() },
    run: { id: sessionId, url: null },
    subject: { type: "ticket", tracker: "jira", key: parent.key, url: browseUrl(parent.key) },
    title: deps.clean(ticket?.title ?? parent.title),
    tickets: breakdown.tickets.map(({ key, title }) => ({
      title: deps.clean(title),
      key: key ?? null,
      url: key === undefined ? null : browseUrl(key),
    })),
    deliveredAt: deps.now().toISOString(),
  };
}

async function askOnce(
  deps: IFeedbackDeps,
  slack: ISlackClient,
  work: FeedbackWork,
  slackUserId: string,
): Promise<AskResult> {
  const askedKey = `${PREFIX}/asked/${workId(work)}`;
  const lastAskedAt = z.string().safeParse(await deps.kv.get(lastAskedKey(slackUserId))).data;
  const decision = decideAsk({
    settings: deps.settings.ask,
    alreadyAsked: (await deps.kv.get(askedKey)) !== undefined,
    lastAskedAt: lastAskedAt === undefined ? undefined : new Date(lastAskedAt),
    now: deps.now(),
    sample: askSample(workId(work), slackUserId),
  });
  if (!decision.ask) {
    return decision.reason;
  }

  // Saved before the message is sent: a send that fails halfway must not lead to a second one.
  await deps.kv.put(askedKey, true);
  await deps.kv.put(lastAskedKey(slackUserId), deps.now().toISOString());

  const sent = await slack.chat.postMessage({
    channel: slackUserId,
    ...askMessage(work, { score: null, commented: false }),
    unfurl_links: false,
  });
  if (sent.channel === undefined || sent.ts === undefined) {
    throw new Error("Slack did not return the message it posted");
  }

  const ask: Ask = { work, slackUserId, score: null, comments: [] };
  await deps.kv.put(askKey(sent.channel, sent.ts), ask);
  return "asked";
}

async function answerAsk(
  deps: IFeedbackDeps,
  target: { channelId: string; messageTs: string; slackUserId: string },
  change: (ask: Ask) => Ask,
): Promise<boolean> {
  const key = askKey(target.channelId, target.messageTs);
  return withLock(key, async () => {
    const stored = askSchema.safeParse(await deps.kv.get(key)).data;
    if (
      !deps.settings.enabled ||
      stored === undefined ||
      stored.slackUserId !== target.slackUserId
    ) {
      return false;
    }

    const ask = change(stored);
    await deps.kv.put(key, ask);

    const comment = ask.comments.map((entry) => entry.text).join("\n\n");
    await deps.save({
      ...recordBase(ask.work),
      id: `slack:${target.channelId}:${target.messageTs}`,
      source: "slack_rating",
      person: { system: "slack", id: ask.slackUserId },
      score: ask.score,
      comment: comment === "" ? null : comment,
      outcome: null,
      url: null,
      createdAt: deps.now().toISOString(),
    });

    await showSaved(deps, target, ask);
    return true;
  });
}

/** Best effort: the record is already stored, so a failed message update loses nothing. */
async function showSaved(
  deps: IFeedbackDeps,
  target: { channelId: string; messageTs: string },
  ask: Ask,
): Promise<void> {
  try {
    const slack = await deps.slack();
    await slack.chat.update({
      channel: target.channelId,
      ts: target.messageTs,
      ...askMessage(ask.work, { score: ask.score, commented: ask.comments.length > 0 }),
    });
  } catch (error) {
    deps.log("feedback-update-failed", { error: reason(error) });
  }
}

async function checkWork(deps: IFeedbackDeps, id: string): Promise<void> {
  const work = workSchema.safeParse(await deps.kv.get(workKey(id))).data;
  const now = deps.now();
  const ageMs = work === undefined ? Infinity : now.getTime() - Date.parse(work.deliveredAt);
  const final = ageMs >= deps.settings.watchJiraDays * DAY_MS;

  if (work !== undefined) {
    try {
      const activity = await deps.jira.readActivity(work.subject.key);
      for (const signal of jiraSignals({ work, workId: id, activity, now, final })) {
        const comment = signal.comment === null ? null : cleanComment(deps, signal.comment);
        await deps.save({ ...recordBase(work), ...signal, comment, score: null });
      }
    } catch (error) {
      deps.log("feedback-jira-failed", { parent: work.subject.key, error: reason(error) });
    }
  }

  if (final) {
    await updateWatched(deps, (ids) => ids.filter((other) => other !== id));
  }
}

function recordBase(
  work: FeedbackWork,
): Pick<FeedbackRecord, "schemaVersion" | "agent" | "run" | "subject" | "tickets"> {
  const { agent, run, subject, tickets } = work;
  return { schemaVersion: 1, agent, run, subject, tickets };
}

async function readWatched(deps: IFeedbackDeps): Promise<string[]> {
  return watchedSchema.safeParse(await deps.kv.get(WATCHED_KEY)).data ?? [];
}

async function updateWatched(
  deps: IFeedbackDeps,
  change: (ids: readonly string[]) => string[],
): Promise<void> {
  await withLock(WATCHED_KEY, async () => {
    await deps.kv.put(WATCHED_KEY, change(await readWatched(deps)));
  });
}

function workKey(id: string): string {
  return `${PREFIX}/work/${id}`;
}

function lastAskedKey(slackUserId: string): string {
  return `${PREFIX}/last-asked/${slackUserId}`;
}

function askKey(channelId: string, ts: string): string {
  return `${PREFIX}/ask/${channelId}/${ts}`;
}

function cleanComment(deps: IFeedbackDeps, text: string): string {
  return redactEmails(deps.clean(text)).trim().slice(0, MAX_COMMENT_CHARS);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
