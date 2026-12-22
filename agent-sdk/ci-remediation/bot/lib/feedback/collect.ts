import type { HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";
import { withLock } from "../lock.js";
import { type AskDecision, askSample, decideAsk, type IAskSettings } from "./ask-policy.js";
import {
  type GitHubActor,
  hasHumanCommit,
  type IGitHubFeedback,
  type IPullCommit,
  isAutomation,
} from "./github-events.js";
import { findSlackUser, type IAskPerson, type IPersonSettings } from "./person.js";
import {
  type FeedbackRecord,
  type FeedbackSubject,
  type FeedbackWork,
  subjectKey,
  workSchema,
} from "./record.js";
import { askMessage, type ISlackClient } from "./slack.js";

const PREFIX = "feedback/v1";
const MAX_COMMENT_CHARS = 4_000;
/** A direct message outside a thread counts as a reply to the last ask for this long. */
const LOOSE_REPLY_HOURS = 7 * 24;
const HOUR_MS = 3_600_000;

const askSchema = z.object({
  work: workSchema,
  headline: z.string(),
  slackUserId: z.string(),
  score: z.number().nullable(),
  comments: z.array(z.object({ ts: z.string(), text: z.string() })),
});

const lastAskSchema = z.object({ at: z.string(), channelId: z.string(), ts: z.string() });

type Ask = z.infer<typeof askSchema>;

export interface IFeedbackSettings extends IPersonSettings {
  /** False sends no messages and stores no records. */
  enabled: boolean;
  ask: IAskSettings;
  /** Extra GitHub logins to treat as automation, such as bots with user accounts. */
  ignoredLogins: readonly string[];
  /** Slack member IDs that may download every record by sending "export feedback". */
  exportUserIds: readonly string[];
}

export interface IFeedbackDeps {
  agentName: string;
  agentVersion(): Promise<string>;
  settings: IFeedbackSettings;
  kv: Pick<HostKvApi, "get" | "put">;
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

export interface IFeedback {
  /** Remember a piece of work so that later feedback can be tied to it. Never throws. */
  workOpened(work: Omit<FeedbackWork, "agent">): Promise<void>;
  /** Ask one person about work passed to `workOpened`, if the ask policy allows. Never throws. */
  askPerson(input: {
    subject: FeedbackSubject;
    person: IAskPerson;
    headline: string;
  }): Promise<AskResult>;
  /** Store a score clicked in Slack. False when the click does not answer an ask. */
  scoreClicked(input: {
    channelId: string;
    messageTs: string;
    slackUserId: string;
    score: number;
  }): Promise<boolean>;
  /** Store a Slack reply. False when the message does not answer an ask. */
  replyReceived(input: {
    channelId: string;
    threadTs: string;
    ts: string;
    slackUserId: string;
    text: string;
  }): Promise<boolean>;
  /** Store a comment, review or outcome when it is about tracked work and a person wrote it. */
  gitHubItem(
    item: IGitHubFeedback,
    source: { ownLogin(): Promise<string | null>; commits(): Promise<readonly IPullCommit[]> },
  ): Promise<boolean>;
}

export function createFeedback(deps: IFeedbackDeps): IFeedback {
  return {
    async workOpened(work) {
      if (!deps.settings.enabled) {
        return;
      }
      try {
        const agent = { name: deps.agentName, version: await deps.agentVersion() };
        await deps.kv.put(workKey(work.subject), { ...work, agent });
      } catch (error) {
        deps.log("feedback-track-failed", { work: subjectKey(work.subject), error: reason(error) });
      }
    },

    async askPerson(input) {
      const work = subjectKey(input.subject);
      let result: AskResult;
      try {
        result = deps.settings.enabled ? await sendAsk(deps, input) : "disabled";
      } catch (error) {
        result = "failed";
        deps.log("feedback-ask-failed", { work, error: reason(error) });
      }
      deps.log("feedback-ask", { work, result });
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
      const addComment = (ask: Ask): Ask => ({
        ...ask,
        comments: [...ask.comments.filter((earlier) => earlier.ts !== ts), comment],
      });
      if (await answerAsk(deps, { channelId, messageTs: threadTs, slackUserId }, addComment)) {
        return true;
      }
      const last = await readLastAsk(deps, slackUserId);
      const ageMs = last === undefined ? Infinity : deps.now().getTime() - Date.parse(last.at);
      if (last === undefined || threadTs !== ts || ageMs > LOOSE_REPLY_HOURS * HOUR_MS) {
        return false;
      }
      return answerAsk(
        deps,
        { channelId: last.channelId, messageTs: last.ts, slackUserId },
        addComment,
      );
    },

    async gitHubItem(item, source) {
      const work = deps.settings.enabled ? await readWork(deps, item.subject) : undefined;
      if (work === undefined) {
        return false;
      }
      const ownLogin = await source.ownLogin();
      const isAutomated = (actor: GitHubActor): boolean =>
        isAutomation(actor, ownLogin, deps.settings.ignoredLogins);
      const human = item.actor !== undefined && !isAutomated(item.actor) ? item.actor : undefined;
      if (human === undefined && item.source !== "pr_outcome") {
        return false;
      }
      await deps.save({
        schemaVersion: 1,
        id: item.id,
        ...recordWork(work),
        source: item.source,
        person: human === undefined ? null : { system: "github", id: human.login },
        score: null,
        comment: item.comment === null ? null : cleanComment(deps, item.comment),
        outcome: item.outcome,
        changedByHuman: await changedByHuman(deps, work, item, source.commits, isAutomated),
        url: item.url,
        createdAt: item.createdAt ?? deps.now().toISOString(),
      });
      return true;
    },
  };
}

async function sendAsk(
  deps: IFeedbackDeps,
  input: { subject: FeedbackSubject; person: IAskPerson; headline: string },
): Promise<AskResult> {
  const work = await readWork(deps, input.subject);
  if (work === undefined) {
    throw new Error("the work was not tracked");
  }
  const slack = await deps.slack();
  const slackUserId = await findSlackUser(slack, deps.settings, input.person);
  if (slackUserId === undefined) {
    return "no-slack-user";
  }
  return withLock(`${PREFIX}/person/${slackUserId}`, async () => {
    const askedKey = `${PREFIX}/asked/${subjectKey(work.subject)}/${slackUserId}`;
    const last = await readLastAsk(deps, slackUserId);
    const decision = decideAsk({
      settings: deps.settings.ask,
      alreadyAsked: (await deps.kv.get(askedKey)) === true,
      lastAskedAt: last === undefined ? undefined : new Date(last.at),
      now: deps.now(),
      sample: askSample(subjectKey(work.subject), slackUserId),
    });
    if (!decision.ask) {
      return decision.reason;
    }
    // Claimed before sending: a send that fails halfway must not lead to a second message.
    await deps.kv.put(askedKey, true);
    const message = askMessage(input.headline, { score: null, commented: false });
    const sent = await slack.chat.postMessage({
      channel: slackUserId,
      ...message,
      unfurl_links: false,
    });
    if (sent.channel === undefined || sent.ts === undefined) {
      throw new Error("Slack did not return the message it posted");
    }
    const ask: Ask = { work, headline: input.headline, slackUserId, score: null, comments: [] };
    await deps.kv.put(askKey(sent.channel, sent.ts), ask);
    await deps.kv.put(`${PREFIX}/last-ask/${slackUserId}`, {
      at: deps.now().toISOString(),
      channelId: sent.channel,
      ts: sent.ts,
    });
    return "asked";
  });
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
      schemaVersion: 1,
      id: `slack:${target.channelId}:${target.messageTs}`,
      ...recordWork(ask.work),
      source: "slack_rating",
      person: { system: "slack", id: ask.slackUserId },
      score: ask.score,
      comment: comment === "" ? null : comment,
      outcome: null,
      changedByHuman: null,
      url: null,
      createdAt: deps.now().toISOString(),
    });
    await showSaved(deps, target, ask);
    return true;
  });
}

/** Best effort: the record is already stored, so a failed card update loses nothing. */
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
      ...askMessage(ask.headline, { score: ask.score, commented: ask.comments.length > 0 }),
    });
  } catch (error) {
    deps.log("feedback-update-failed", { error: reason(error) });
  }
}

async function changedByHuman(
  deps: IFeedbackDeps,
  work: FeedbackWork,
  item: IGitHubFeedback,
  commits: () => Promise<readonly IPullCommit[]>,
  isAutomated: (actor: GitHubActor) => boolean,
): Promise<boolean | null> {
  if (item.closedHeadSha === undefined) {
    return null;
  }
  if (work.commits.includes(item.closedHeadSha)) {
    return false;
  }
  try {
    return hasHumanCommit(await commits(), work.commits, isAutomated);
  } catch (error) {
    deps.log("feedback-commits-failed", { work: subjectKey(work.subject), error: reason(error) });
    return null;
  }
}

async function readWork(
  deps: IFeedbackDeps,
  subject: FeedbackSubject,
): Promise<FeedbackWork | undefined> {
  return workSchema.safeParse(await deps.kv.get(workKey(subject))).data;
}

async function readLastAsk(
  deps: IFeedbackDeps,
  slackUserId: string,
): Promise<z.infer<typeof lastAskSchema> | undefined> {
  return lastAskSchema.safeParse(await deps.kv.get(`${PREFIX}/last-ask/${slackUserId}`)).data;
}

function recordWork(work: FeedbackWork): Pick<FeedbackRecord, "agent" | "run" | "subject"> {
  return { agent: work.agent, run: work.run, subject: work.subject };
}

function workKey(subject: FeedbackSubject): string {
  return `${PREFIX}/work/${subjectKey(subject)}`;
}

function askKey(channelId: string, ts: string): string {
  return `${PREFIX}/ask/${channelId}/${ts}`;
}

function cleanComment(deps: IFeedbackDeps, text: string): string {
  return deps.clean(text).trim().slice(0, MAX_COMMENT_CHARS);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
