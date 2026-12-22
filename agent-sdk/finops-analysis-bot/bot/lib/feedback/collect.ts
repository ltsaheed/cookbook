import type { AuthContext, HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";

import { withLock } from "../lock.js";
import type { IDailyReport } from "../metrics.js";
import { type AskDecision, askSample, decideAsk, type IAskSettings } from "./ask-policy.js";
import { cleanComment } from "./clean-comment.js";
import { type FeedbackRecord, type FeedbackWork, workSchema } from "./record.js";
import {
  askMessage,
  type AskPlace,
  commentFromReply,
  type IFeedbackSlack,
  reportHeadline,
  savedStatus,
} from "./slack.js";

export interface IFeedbackSettings {
  /** False sends no messages and stores no records. */
  enabled: boolean;
  /** How often to ask one person by direct message. */
  ask: IAskSettings;
  /** How often to post the score buttons in the report threads of one channel. */
  threadAsk: IAskSettings;
  /** Who gets a direct message: the caller's principal ID to their Slack member ID. */
  slackUserIds: Readonly<Record<string, string>>;
  /** Channels to collect thread replies from, at most 10. Empty means every joined channel. */
  reportChannelIds: readonly string[];
  /** Slack member IDs that may download every record by sending "export feedback". */
  exportUserIds: readonly string[];
}

export interface IFeedbackDeps {
  agentName: string;
  agentVersion(): Promise<string>;
  settings: IFeedbackSettings;
  /** False when button clicks cannot reach this process, so asking would post dead buttons. */
  canReceiveAnswers: boolean;
  kv: Pick<HostKvApi, "get" | "put">;
  slack(): Promise<IFeedbackSlack>;
  /** Store a record. A record with the same ID must be replaced. */
  save(record: FeedbackRecord): Promise<void>;
  now(): Date;
  log(event: string, fields?: Record<string, string | undefined>): void;
}

export interface IDeliveredReport {
  report: IDailyReport;
  channelId: string;
  threadTs: string;
  runId: string;
  /** Who started the run. The schedule runs as the app, not as a person. */
  auth: AuthContext | null;
}

export type AskResult =
  | "asked-person"
  | "asked-thread"
  | "disabled"
  | "cannot-receive-answers"
  | "failed"
  | Extract<AskDecision, { ask: false }>["reason"];

interface IThreadMessage {
  channelId: string;
  threadTs: string;
  slackUserId: string;
}

interface IReply extends IThreadMessage {
  ts: string;
  text: string;
}

export interface IFeedback {
  /** Remember a fully posted report, then ask for a score if the policy allows. Never throws. */
  reportDelivered(input: IDeliveredReport): Promise<AskResult>;
  /** Store a clicked score. False when the click does not answer an ask. */
  scoreClicked(input: {
    channelId: string;
    messageTs: string;
    slackUserId: string;
    score: number;
  }): Promise<boolean>;
  /** Store a direct message as a comment. False when it does not answer an ask. */
  directMessage(input: IReply): Promise<boolean>;
  /** Store a reply in a report's thread. False when the thread is not a report. */
  reportReply(input: IReply): Promise<boolean>;
  /** Store an emoji on a report's parent message. False when the message is not a report. */
  reportReaction(input: IThreadMessage & { reaction: string }): Promise<boolean>;
}

const PREFIX = "feedback/v1";
/** A direct message outside a thread counts as a reply to the last ask for this long. */
const LOOSE_REPLY_MS = 7 * 24 * 3_600_000;

const askSchema = z.object({
  work: workSchema,
  headline: z.string(),
  /** The only person who may answer. Null when the buttons are in the report's thread. */
  slackUserId: z.string().nullable(),
});

/** Saved per person, so two people who answer at once cannot overwrite each other. */
const answerSchema = z.object({
  score: z.number().nullable(),
  comments: z.array(z.object({ ts: z.string(), text: z.string() })),
});

const lastAskSchema = z.object({ at: z.string(), channelId: z.string(), ts: z.string() });

type Ask = z.infer<typeof askSchema>;
type Answer = z.infer<typeof answerSchema>;

export function createFeedback(deps: IFeedbackDeps): IFeedback {
  return {
    async reportDelivered(input) {
      let result: AskResult;
      try {
        result = deps.settings.enabled ? await trackAndAsk(deps, input) : "disabled";
      } catch (error) {
        result = "failed";
        deps.log("feedback-ask-failed", { error: reason(error) });
      }
      deps.log("feedback-ask", { reportDate: input.report.reportDate, result });
      return result;
    },

    async scoreClicked({ score, ...target }) {
      return answerAsk(deps, target, (answer) => ({ ...answer, score }));
    },

    async directMessage(input) {
      const { channelId, threadTs, ts, slackUserId } = input;
      const addComment = commentAdder(ts, input.text);
      if (await answerAsk(deps, { channelId, messageTs: threadTs, slackUserId }, addComment)) {
        return true;
      }

      const last = lastAskSchema.safeParse(await deps.kv.get(lastAskKey(slackUserId))).data;
      const isLoose = threadTs === ts;
      if (!isLoose || last === undefined || !isRecent(deps, last.at)) {
        return false;
      }
      return answerAsk(
        deps,
        { channelId: last.channelId, messageTs: last.ts, slackUserId },
        addComment,
      );
    },

    async reportReply(input) {
      const work = await readWork(deps, input);
      if (work === undefined) {
        return false;
      }

      const { channelId, threadTs, ts, slackUserId } = input;
      const comment = commentFromReply(input.text);
      const askTs = z.string().safeParse(await deps.kv.get(threadAskKey(channelId, threadTs))).data;
      if (comment !== undefined && askTs !== undefined) {
        const target = { channelId, messageTs: askTs, slackUserId };
        return answerAsk(deps, target, commentAdder(ts, comment));
      }

      const text = cleanComment(input.text);
      if (text === "") {
        return false;
      }
      await deps.save({
        ...newRecord(deps, work, slackUserId),
        id: `slack-reply:${channelId}:${ts}`,
        source: "report_reply",
        comment: text,
      });
      return true;
    },

    async reportReaction({ reaction, ...message }) {
      const work = await readWork(deps, message);
      if (work === undefined) {
        return false;
      }

      const { channelId, threadTs, slackUserId } = message;
      await deps.save({
        ...newRecord(deps, work, slackUserId),
        id: `slack-reaction:${channelId}:${threadTs}:${slackUserId}:${reaction}`,
        source: "report_reaction",
        reaction,
      });
      return true;
    },
  };
}

async function trackAndAsk(deps: IFeedbackDeps, input: IDeliveredReport): Promise<AskResult> {
  const slack = await deps.slack();
  const url = await readPermalink(deps, slack, input);
  const work: FeedbackWork = {
    agent: { name: deps.agentName, version: await deps.agentVersion() },
    run: { id: input.runId },
    subject: {
      type: "report",
      businessId: input.report.businessId,
      reportDate: input.report.reportDate,
      channelId: input.channelId,
      threadTs: input.threadTs,
      url,
    },
  };
  await deps.kv.put(workKey(input.channelId, input.threadTs), work);

  if (!deps.canReceiveAnswers) {
    return "cannot-receive-answers";
  }
  if (url === null) {
    return "failed";
  }

  const slackUserId = requesterSlackId(deps.settings, input.auth);
  const ask: Ask = { work, headline: reportHeadline(input.report, url), slackUserId };
  const audience = slackUserId ?? `channel:${input.channelId}`;
  const settings = slackUserId === null ? deps.settings.threadAsk : deps.settings.ask;
  return withLock(`${PREFIX}/lock/${audience}`, async () => {
    const decision = await decide(deps, { settings, audience, work });
    if (!decision.ask) {
      return decision.reason;
    }

    // Saved before anything is sent: a send that fails halfway must not lead to a second one.
    await deps.kv.put(askedKey(audience, work), true);
    await deps.kv.put(lastAskedKey(audience), deps.now().toISOString());
    await sendAsk(deps, slack, ask);
    return slackUserId === null ? "asked-thread" : "asked-person";
  });
}

/** Null when Slack gives no link. The report is still tracked, but nobody is asked about it. */
async function readPermalink(
  deps: IFeedbackDeps,
  slack: IFeedbackSlack,
  input: IDeliveredReport,
): Promise<string | null> {
  try {
    const message = { channel: input.channelId, message_ts: input.threadTs };
    return (await slack.chat.getPermalink(message)).permalink ?? null;
  } catch (error) {
    deps.log("feedback-link-failed", { error: reason(error) });
    return null;
  }
}

function requesterSlackId(settings: IFeedbackSettings, auth: AuthContext | null): string | null {
  if (auth === null || auth.principalType !== "user") {
    return null;
  }
  return Object.hasOwn(settings.slackUserIds, auth.principalId)
    ? (settings.slackUserIds[auth.principalId] ?? null)
    : null;
}

async function decide(
  deps: IFeedbackDeps,
  input: { settings: IAskSettings; audience: string; work: FeedbackWork },
): Promise<AskDecision> {
  const { settings, audience, work } = input;
  const lastAskedAt = z.string().safeParse(await deps.kv.get(lastAskedKey(audience))).data;
  return decideAsk({
    settings,
    alreadyAsked: (await deps.kv.get(askedKey(audience, work))) !== undefined,
    lastAskedAt: lastAskedAt === undefined ? undefined : new Date(lastAskedAt),
    now: deps.now(),
    sample: askSample(work.subject.threadTs, audience),
  });
}

async function sendAsk(deps: IFeedbackDeps, slack: IFeedbackSlack, ask: Ask): Promise<void> {
  const { channelId, threadTs } = ask.work.subject;
  const sent = await slack.chat.postMessage({
    channel: ask.slackUserId ?? channelId,
    thread_ts: ask.slackUserId === null ? threadTs : undefined,
    ...askMessage(ask.headline, placeOf(ask)),
    unfurl_links: false,
  });
  if (sent.channel === undefined || sent.ts === undefined) {
    throw new Error("Slack did not return the message it posted");
  }

  await deps.kv.put(askKey(sent.channel, sent.ts), ask);
  if (ask.slackUserId === null) {
    await deps.kv.put(threadAskKey(channelId, threadTs), sent.ts);
    return;
  }
  await deps.kv.put(lastAskKey(ask.slackUserId), {
    at: deps.now().toISOString(),
    channelId: sent.channel,
    ts: sent.ts,
  });
}

/** `change` returns undefined when there is nothing to store. */
async function answerAsk(
  deps: IFeedbackDeps,
  target: { channelId: string; messageTs: string; slackUserId: string },
  change: (answer: Answer) => Answer | undefined,
): Promise<boolean> {
  const { channelId, messageTs, slackUserId } = target;
  const ask = askSchema.safeParse(await deps.kv.get(askKey(channelId, messageTs))).data;
  const mayAnswer = ask?.slackUserId === null || ask?.slackUserId === slackUserId;
  if (!deps.settings.enabled || ask === undefined || !mayAnswer) {
    return false;
  }

  const key = `${PREFIX}/answer/${channelId}/${messageTs}/${slackUserId}`;
  return withLock(key, async () => {
    const stored = answerSchema.safeParse(await deps.kv.get(key)).data;
    const answer = change(stored ?? { score: null, comments: [] });
    if (answer === undefined) {
      return false;
    }

    await deps.kv.put(key, answer);
    const comment = answer.comments.map((entry) => entry.text).join("\n\n");
    await deps.save({
      ...newRecord(deps, ask.work, slackUserId),
      id: `slack:${channelId}:${messageTs}:${slackUserId}`,
      source: "slack_rating",
      score: answer.score,
      comment: comment === "" ? null : comment,
    });

    await showSaved(deps, target, ask, answer);
    return true;
  });
}

/** Best effort: the record is already stored, so a failed confirmation loses nothing. */
async function showSaved(
  deps: IFeedbackDeps,
  target: { channelId: string; messageTs: string; slackUserId: string },
  ask: Ask,
  answer: Answer,
): Promise<void> {
  const status = savedStatus({ score: answer.score, commented: answer.comments.length > 0 });
  try {
    const slack = await deps.slack();
    if (ask.slackUserId === null) {
      // The whole channel sees the buttons, so only the person who answered sees their score.
      await slack.chat.postEphemeral({
        channel: target.channelId,
        thread_ts: ask.work.subject.threadTs,
        user: target.slackUserId,
        text: status,
      });
      return;
    }
    await slack.chat.update({
      channel: target.channelId,
      ts: target.messageTs,
      ...askMessage(ask.headline, placeOf(ask), status),
    });
  } catch (error) {
    deps.log("feedback-confirm-failed", { error: reason(error) });
  }
}

function commentAdder(ts: string, rawText: string): (answer: Answer) => Answer | undefined {
  const text = cleanComment(rawText);
  return (answer) => {
    if (text === "") {
      return undefined;
    }
    const earlier = answer.comments.filter((comment) => comment.ts !== ts);
    return { ...answer, comments: [...earlier, { ts, text }] };
  };
}

function newRecord(
  deps: IFeedbackDeps,
  work: FeedbackWork,
  slackUserId: string,
): Omit<FeedbackRecord, "id" | "source"> {
  return {
    schemaVersion: 1,
    ...work,
    person: { system: "slack", id: slackUserId },
    score: null,
    comment: null,
    reaction: null,
    createdAt: deps.now().toISOString(),
  };
}

async function readWork(
  deps: IFeedbackDeps,
  message: { channelId: string; threadTs: string },
): Promise<FeedbackWork | undefined> {
  if (!deps.settings.enabled) {
    return undefined;
  }
  return workSchema.safeParse(await deps.kv.get(workKey(message.channelId, message.threadTs))).data;
}

function isRecent(deps: IFeedbackDeps, at: string): boolean {
  return deps.now().getTime() - Date.parse(at) <= LOOSE_REPLY_MS;
}

function placeOf(ask: Ask): AskPlace {
  return ask.slackUserId === null ? "report-thread" : "direct-message";
}

function workKey(channelId: string, threadTs: string): string {
  return `${PREFIX}/work/${channelId}/${threadTs}`;
}

function askedKey(audience: string, work: FeedbackWork): string {
  return `${PREFIX}/asked/${audience}/${work.subject.channelId}/${work.subject.threadTs}`;
}

function lastAskedKey(audience: string): string {
  return `${PREFIX}/last-asked/${audience}`;
}

function lastAskKey(slackUserId: string): string {
  return `${PREFIX}/last-ask/${slackUserId}`;
}

function askKey(channelId: string, ts: string): string {
  return `${PREFIX}/ask/${channelId}/${ts}`;
}

function threadAskKey(channelId: string, threadTs: string): string {
  return `${PREFIX}/thread-ask/${channelId}/${threadTs}`;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
