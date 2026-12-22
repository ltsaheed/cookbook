import type { HostKvApi } from "@grok/agent-sdk";
import { withLock } from "../lock.js";
import { type AskDecision, askSample, decideAsk, type IAskSettings } from "./ask-policy.js";
import { type GitHubActor, type IGitHubFeedback, isAutomation } from "./github-events.js";
import { askHeadline } from "./headline.js";
import {
  contactRequest,
  findSlackUser,
  findSlackUserInReply,
  type IAskPerson,
  type IPersonSettings,
  redactEmails,
} from "./person.js";
import {
  type FeedbackClaim,
  type FeedbackRecord,
  type FeedbackWork,
  type PullSubject,
  recordWork,
  subjectKey,
  ticketSubject,
} from "./record.js";
import { askMessage, type ISlackClient } from "./slack.js";
import {
  type Ask,
  askKey,
  type AskProgress,
  askSchema,
  claimKey,
  lastAskKey,
  personKey,
  progressKey,
  readClaim,
  readLastAsk,
  readProgress,
  readText,
  readWork,
  workKey,
} from "./store.js";

const MAX_COMMENT_CHARS = 4_000;
/** A direct message outside a thread counts as a reply to the last ask for this long. */
const LOOSE_REPLY_HOURS = 7 * 24;
const HOUR_MS = 3_600_000;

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
  kv: Pick<HostKvApi, "get" | "put" | "delete">;
  /** Name of the system the tickets live in, such as "linear". */
  tracker: string;
  slack(): Promise<ISlackClient>;
  /** Store a record. A record with the same ID must be replaced. */
  save(record: FeedbackRecord): Promise<void>;
  /** Remove secrets and unsafe characters from text a person wrote. */
  clean(text: string): string;
  now(): Date;
  log(event: string, fields?: Record<string, string | number | boolean | undefined>): void;
}

type AskResult =
  | "asked"
  | "nobody"
  | "contact-requested"
  | "no-slack-user"
  | "failed"
  | Extract<AskDecision, { ask: false }>["reason"];

interface IAskRequest {
  work: FeedbackWork;
  person: IAskPerson;
  headline: string;
  /** Post a public comment on the work. Called when the person has no Slack match. */
  comment(body: string): Promise<void>;
}

export interface ITicketComment {
  id: string;
  /** User ID in the tracker. */
  authorId: string;
  body: string;
  createdAt: string;
}

/** What `gitHubItem` may read from and write to GitHub and the tracker. */
export interface IFeedbackSource {
  ownLogin(): Promise<string | null>;
  /** Emails on the commits that `login` wrote in the pull request. */
  emails(login: string): Promise<readonly string[]>;
  /** Comment on the pull request the item is about. */
  comment(body: string): Promise<void>;
  /** Comments that people wrote on the ticket. */
  ticketComments(ticketKey: string): Promise<readonly ITicketComment[]>;
}

export interface IFeedback {
  /** Remember a claimed ticket, so that its pull requests can be found later. Never throws. */
  ticketClaimed(claim: Pick<FeedbackClaim, "run" | "ticket">): Promise<void>;
  /** Forget a ticket the agent handed back. Never throws. */
  ticketReleased(ticketKey: string): Promise<void>;
  /** Tie a pull request to the first of these tickets that the agent claimed. Never throws. */
  pullLinked(subject: PullSubject, ticketKeys: readonly string[]): Promise<void>;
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
   * Store a comment, review or outcome when it is about a linked pull request and a person wrote
   * it. An outcome also stores the ticket's comments and asks for a score. A reply that gives a
   * requested Slack contact sends that ask instead of being stored. False when the item was not
   * used.
   */
  gitHubItem(item: IGitHubFeedback, source: IFeedbackSource): Promise<boolean>;
}

export function createFeedback(deps: IFeedbackDeps): IFeedback {
  return {
    async ticketClaimed({ run, ticket }) {
      if (!deps.settings.enabled) {
        return;
      }
      await tracked(deps, subjectKey(ticket), async () => {
        const agent = { name: deps.agentName, version: await deps.agentVersion() };
        const claimedAt = deps.now().toISOString();
        const title = cleanLine(deps, ticket.title);
        const claim: FeedbackClaim = { agent, run, ticket: { ...ticket, title }, claimedAt };
        await deps.kv.put(claimKey(ticket), claim);
      });
    },

    async ticketReleased(ticketKey) {
      const key = claimKey({ tracker: deps.tracker, key: ticketKey });
      await tracked(deps, ticketKey, () => deps.kv.delete(key));
    },

    async pullLinked(subject, ticketKeys) {
      if (!deps.settings.enabled) {
        return;
      }
      await tracked(deps, subjectKey(subject), async () => {
        if ((await readWork(deps, subject)) !== undefined) {
          return;
        }
        for (const ticketKey of ticketKeys) {
          const claim = await readClaim(deps, { tracker: deps.tracker, key: ticketKey });
          if (claim !== undefined) {
            const work: FeedbackWork = { ...claim, subject };
            await deps.kv.put(workKey(subject), work);
            return;
          }
        }
      });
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
        url: item.url,
        createdAt: item.createdAt ?? deps.now().toISOString(),
      });

      if (item.closedPull !== undefined) {
        const { author } = item.closedPull;
        const asked = author !== undefined && !isAutomated(author) ? author : human;
        await collectTicketComments(deps, work, source);
        await askPerson(deps, {
          work,
          person: asked && { login: asked.login, emails: () => source.emails(asked.login) },
          headline: askHeadline(work, {
            pullTitle: cleanLine(deps, item.closedPull.title),
            merged: item.outcome === "merged",
          }),
          comment: source.comment,
        });
      }

      return true;
    },
  };
}

/** Never throws, so a failed ask does not lose the outcome or make GitHub send it again. */
async function askPerson(
  deps: IFeedbackDeps,
  input: Omit<IAskRequest, "person"> & { person: IAskPerson | undefined },
): Promise<void> {
  const { person } = input;
  const work = subjectKey(input.work.subject);
  let result: AskResult;
  try {
    result =
      person === undefined ? "nobody" : await askOrRequestContact(deps, { ...input, person });
  } catch (error) {
    result = "failed";
    deps.log("feedback-ask-failed", { work, error: reason(error) });
  }
  deps.log("feedback-ask", { work, result });
}

/** Best effort: the tracker may be unavailable, and the pull request outcome is already stored. */
async function collectTicketComments(
  deps: IFeedbackDeps,
  work: FeedbackWork,
  source: IFeedbackSource,
): Promise<void> {
  const { ticket } = work;
  const claimedAt = Date.parse(work.claimedAt);
  try {
    for (const comment of await source.ticketComments(ticket.key)) {
      const text = cleanComment(deps, comment.body);
      const isAfterClaim = Date.parse(comment.createdAt) >= claimedAt;
      if (text === "" || !isAfterClaim) {
        continue;
      }
      await deps.save({
        schemaVersion: 1,
        id: `${ticket.tracker}:ticket_comment:${comment.id}`,
        ...recordWork(work),
        subject: ticketSubject(work),
        source: "ticket_comment",
        person: { system: ticket.tracker, id: comment.authorId },
        score: null,
        comment: text,
        outcome: null,
        url: ticket.url,
        createdAt: comment.createdAt,
      });
    }
  } catch (error) {
    deps.log("feedback-ticket-failed", { ticket: ticket.key, error: reason(error) });
  }
}

async function askOrRequestContact(deps: IFeedbackDeps, input: IAskRequest): Promise<AskResult> {
  const { work } = input;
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

    if (!deps.settings.requestContact) {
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
  if (comment === null) {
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
  await deps.kv.put(lastAskKey(input.slackUserId), {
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

async function tracked(
  deps: IFeedbackDeps,
  work: string,
  task: () => Promise<void>,
): Promise<void> {
  try {
    await task();
  } catch (error) {
    deps.log("feedback-track-failed", { work, error: reason(error) });
  }
}

function cleanComment(deps: IFeedbackDeps, text: string): string {
  return redactEmails(deps.clean(text)).trim().slice(0, MAX_COMMENT_CHARS);
}

function cleanLine(deps: IFeedbackDeps, text: string): string {
  return redactEmails(deps.clean(text)).replace(/\s+/g, " ").trim();
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
