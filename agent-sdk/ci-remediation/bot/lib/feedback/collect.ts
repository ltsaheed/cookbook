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
import {
  contactRequest,
  findSlackUser,
  findSlackUserInReply,
  type IAskPerson,
  type IPersonSettings,
  redactEmails,
} from "./person.js";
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

/** How far the ask to one person about one piece of work has got. */
const progressSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("contact-requested"), headline: z.string() }),
  /** `contactItem` is the comment that gave the contact, so a redelivery is recognised. */
  z.object({ status: z.literal("sent"), contactItem: z.string().optional() }),
]);

type Ask = z.infer<typeof askSchema>;
type AskProgress = z.infer<typeof progressSchema>;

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
  | "contact-requested"
  | "disabled"
  | "no-slack-user"
  | "failed"
  | Extract<AskDecision, { ask: false }>["reason"];

interface IAskRequest {
  subject: FeedbackSubject;
  person: IAskPerson;
  headline: string;
  /** Post a public comment on the work. Called when the person has no Slack match. */
  comment?(body: string): Promise<void>;
}

/** What `gitHubItem` may read from and write to GitHub. */
export interface IGitHubSource {
  ownLogin(): Promise<string | null>;
  commits(): Promise<readonly IPullCommit[]>;
  /** Emails on the commits that `login` wrote in another pull request of the same repository. */
  emails(pullNumber: number, login: string): Promise<readonly string[]>;
  /** Comment on the pull request the item is about. */
  comment(body: string): Promise<void>;
}

export interface IFeedback {
  /** Remember a piece of work so that later feedback can be tied to it. Never throws. */
  workOpened(work: Omit<FeedbackWork, "agent">): Promise<void>;
  /** Ask nobody when this work closes, because the agent is about to replace it. Never throws. */
  workReplaced(subject: FeedbackSubject): Promise<void>;
  /**
   * Ask one person about work passed to `workOpened`, if the ask policy allows. Never throws.
   * `gitHubItem` does this for pull requests. Other work calls it when the work is done.
   */
  askPerson(input: IAskRequest): Promise<AskResult>;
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
  /**
   * Store a comment, review or outcome when it is about tracked work and a person wrote it. An
   * outcome also asks for a score. A reply that gives a requested Slack contact sends that ask
   * instead of being stored. False when the item was not used.
   */
  gitHubItem(item: IGitHubFeedback, source: IGitHubSource): Promise<boolean>;
}

export function createFeedback(deps: IFeedbackDeps): IFeedback {
  const askPerson: IFeedback["askPerson"] = async (input) => {
    const work = subjectKey(input.subject);
    let result: AskResult;
    try {
      result = deps.settings.enabled ? await askOrRequestContact(deps, input) : "disabled";
    } catch (error) {
      result = "failed";
      deps.log("feedback-ask-failed", { work, error: reason(error) });
    }
    deps.log("feedback-ask", { work, result });
    return result;
  };

  return {
    askPerson,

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

    async workReplaced(subject) {
      try {
        const work = await readWork(deps, subject);
        if (work !== undefined) {
          const { ask: _replaced, ...rest } = work;
          await deps.kv.put(workKey(subject), rest);
        }
      } catch (error) {
        deps.log("feedback-track-failed", { work: subjectKey(subject), error: reason(error) });
      }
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

      if (human !== undefined && (await contactReceived(deps, work, human, item))) {
        return true;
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

      const { ask } = work;
      if (item.source === "pr_outcome" && ask !== undefined) {
        const ending = item.outcome === "merged" ? "was merged" : "was closed without merging";
        await askPerson({
          subject: work.subject,
          person: { login: ask.login, emails: () => source.emails(ask.emailsFrom, ask.login) },
          headline: `${ask.headline} It ${ending}.`,
          comment: source.comment,
        });
      }

      return true;
    },
  };
}

async function askOrRequestContact(deps: IFeedbackDeps, input: IAskRequest): Promise<AskResult> {
  const work = await readWork(deps, input.subject);
  if (work === undefined) {
    throw new Error("the work was not tracked");
  }

  const { login } = input.person;
  return withLock(personKey("lock", login), async () => {
    const lastAskedAt = await readText(deps, personKey("last-asked", login));
    const decision = decideAsk({
      settings: deps.settings.ask,
      alreadyAsked: (await readProgress(deps, work, login)) !== undefined,
      lastAskedAt: lastAskedAt === undefined ? undefined : new Date(lastAskedAt),
      now: deps.now(),
      sample: askSample(subjectKey(work.subject), login.toLowerCase()),
    });
    if (!decision.ask) {
      return decision.reason;
    }

    const slack = await deps.slack();
    const remembered = await readText(deps, personKey("slack-user", login));
    const slackUserId = await findSlackUser(slack, deps.settings, input.person, remembered);
    if (slackUserId !== undefined) {
      await claimAsk(deps, work, login, { status: "sent" });
      await sendAsk(deps, slack, { work, headline: input.headline, slackUserId });
      return "asked";
    }

    if (input.comment === undefined || !deps.settings.requestContact) {
      return "no-slack-user";
    }

    await claimAsk(deps, work, login, { status: "contact-requested", headline: input.headline });
    await input.comment(contactRequest(login));
    return "contact-requested";
  });
}

/** True when the item answered a contact request, or is a redelivery of the item that did. */
async function contactReceived(
  deps: IFeedbackDeps,
  work: FeedbackWork,
  author: GitHubActor,
  item: IGitHubFeedback,
): Promise<boolean> {
  const { comment } = item;
  if (comment === null || author.login.toLowerCase() !== work.ask?.login.toLowerCase()) {
    return false;
  }

  return withLock(personKey("lock", author.login), async () => {
    const progress = await readProgress(deps, work, author.login);
    if (progress?.status !== "contact-requested") {
      return progress?.contactItem === item.id;
    }

    const logged = { work: subjectKey(work.subject) };
    let matched = false;
    try {
      const slack = await deps.slack();
      const slackUserId = await findSlackUserInReply(slack, comment);
      deps.log("feedback-contact", { ...logged, matched: slackUserId !== undefined });
      if (slackUserId === undefined) {
        return false;
      }

      matched = true;
      await deps.kv.put(personKey("slack-user", author.login), slackUserId);
      await claimAsk(deps, work, author.login, { status: "sent", contactItem: item.id });
      await sendAsk(deps, slack, { work, headline: progress.headline, slackUserId });
    } catch (error) {
      deps.log("feedback-ask-failed", { ...logged, error: reason(error) });
    }
    return matched;
  });
}

/** Saved before anything is sent: a send that fails halfway must not lead to a second one. */
async function claimAsk(
  deps: IFeedbackDeps,
  work: FeedbackWork,
  login: string,
  progress: AskProgress,
): Promise<void> {
  await deps.kv.put(progressKey(work.subject, login), progress);
  await deps.kv.put(personKey("last-asked", login), deps.now().toISOString());
}

async function sendAsk(
  deps: IFeedbackDeps,
  slack: ISlackClient,
  input: Pick<Ask, "work" | "headline" | "slackUserId">,
): Promise<void> {
  const sent = await slack.chat.postMessage({
    channel: input.slackUserId,
    ...askMessage(input.headline, { score: null, commented: false }),
    unfurl_links: false,
  });
  if (sent.channel === undefined || sent.ts === undefined) {
    throw new Error("Slack did not return the message it posted");
  }

  const ask: Ask = { ...input, score: null, comments: [] };
  await deps.kv.put(askKey(sent.channel, sent.ts), ask);
  await deps.kv.put(`${PREFIX}/last-ask/${input.slackUserId}`, {
    at: deps.now().toISOString(),
    channelId: sent.channel,
    ts: sent.ts,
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

async function readProgress(
  deps: IFeedbackDeps,
  work: FeedbackWork,
  login: string,
): Promise<AskProgress | undefined> {
  return progressSchema.safeParse(await deps.kv.get(progressKey(work.subject, login))).data;
}

async function readText(deps: IFeedbackDeps, key: string): Promise<string | undefined> {
  return z.string().safeParse(await deps.kv.get(key)).data;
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

function progressKey(subject: FeedbackSubject, login: string): string {
  return `${PREFIX}/asked/${subjectKey(subject)}/${login.toLowerCase()}`;
}

function personKey(kind: "lock" | "last-asked" | "slack-user", login: string): string {
  return `${PREFIX}/${kind}/${login.toLowerCase()}`;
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
