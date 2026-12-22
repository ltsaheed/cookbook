import { createHash } from "node:crypto";
import type { HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";
import { withLock } from "../lock.js";
import { type AskDecision, askSample, decideAsk } from "./ask-policy.js";
import { findSlackUser, type Requester } from "./person.js";
import { type FeedbackRecord, type FeedbackWork, subjectKey, workSchema } from "./record.js";
import { redactPrivate } from "./redact.js";
import type { IFeedbackSettings } from "./settings.js";
import { askMessage, designHeadline, type ISlackClient } from "./slack.js";

export interface IFeedbackDeps {
  agentName: string;
  agentVersion(): Promise<string>;
  settings: IFeedbackSettings;
  kv: Pick<HostKvApi, "get" | "put">;
  slack(): Promise<ISlackClient>;
  /** Store a record. A record with the same ID must be replaced. */
  save(record: FeedbackRecord): Promise<void>;
  /** Remove unsafe characters from text a person wrote. */
  clean(text: string, maxChars: number): string;
  now(): Date;
  log(event: string, fields: Record<string, string | number | boolean>): void;
}

export type AskResult =
  | "asked"
  | "disabled"
  | "no-slack-user"
  | "failed"
  | Extract<AskDecision, { ask: false }>["reason"];

export interface ITicketComment {
  id: string;
  issueKey: string;
  authorId: string;
  body: string;
  url: string | null;
  createdAt: string;
}

interface IDesign extends Omit<FeedbackWork, "agent"> {
  ticketTitle?: string;
  /** Who may have asked for the design, best match first. */
  people: readonly Requester[];
}

interface IAskTarget {
  channelId: string;
  messageTs: string;
  slackUserId: string;
}

export interface IFeedback {
  /** Remember a finished design and ask one person about it, if allowed. Never throws. */
  designReady(design: IDesign): Promise<AskResult>;
  /** Store a score clicked in Slack. False when the click does not answer an ask. */
  scoreClicked(input: IAskTarget & { score: number }): Promise<boolean>;
  /** True when the thread belongs to an ask, so the message is never a design request. */
  replyReceived(input: IAskTarget & { ts: string; text: string }): Promise<boolean>;
  /** Store a comment on a ticket this agent designed for. False when it did not. */
  ticketComment(comment: ITicketComment): Promise<boolean>;
}

const PREFIX = "feedback/v1";
const MAX_COMMENT_CHARS = 4_000;

const askSchema = z.object({
  work: workSchema,
  headline: z.string(),
  slackUserId: z.string(),
  score: z.number().nullable(),
  comments: z.array(z.object({ ts: z.string(), text: z.string() })),
});

type Ask = z.infer<typeof askSchema>;

export function createFeedback(deps: IFeedbackDeps): IFeedback {
  return {
    async designReady(design) {
      const work = subjectKey(design.subject);
      let result: AskResult;
      try {
        result = deps.settings.enabled ? await trackAndAsk(deps, design) : "disabled";
      } catch (error) {
        result = "failed";
        deps.log("feedback-ask-failed", { work, error: reason(error) });
      }

      const people = design.people.map((person) => `${person.system}:${person.id}`).join(", ");
      deps.log("feedback-ask", { work, result, people });
      return result;
    },

    async scoreClicked({ score, ...target }) {
      return answerAsk(deps, target, (ask) => ({ ...ask, score }));
    },

    async replyReceived({ ts, text, ...target }) {
      const comment = { ts, text: cleanComment(deps, text) };
      return answerAsk(deps, target, (ask) =>
        comment.text === ""
          ? ask
          : { ...ask, comments: [...ask.comments.filter((entry) => entry.ts !== ts), comment] },
      );
    },

    async ticketComment(comment) {
      const key = `ticket/linear/${comment.issueKey.toLowerCase()}`;
      const stored = deps.settings.enabled ? await deps.kv.get(workKey(key)) : undefined;
      const work = workSchema.safeParse(stored).data;
      const text = cleanComment(deps, comment.body);
      if (work === undefined || text === "") {
        return false;
      }

      await deps.save({
        ...work,
        schemaVersion: 1,
        id: `linear:comment:${comment.id}`,
        source: "ticket_comment",
        person: { system: "linear", id: comment.authorId },
        score: null,
        comment: text,
        url: comment.url,
        createdAt: comment.createdAt,
      });
      return true;
    },
  };
}

async function trackAndAsk(deps: IFeedbackDeps, design: IDesign): Promise<AskResult> {
  const { subject, screens, run, ticketTitle, people } = design;
  const agent = { name: deps.agentName, version: await deps.agentVersion() };
  const work: FeedbackWork = { agent, run, subject, screens };
  await deps.kv.put(workKey(subjectKey(subject)), work);

  const slack = await deps.slack();
  const slackUserId = await findSlackUser(slack, deps.settings, people);
  if (slackUserId === undefined) {
    return "no-slack-user";
  }

  return withLock(`${PREFIX}/person/${slackUserId}`, async () => {
    const design = designKey(work);
    const askedKey = `${PREFIX}/asked/${design}/${slackUserId}`;
    const lastAskedKey = `${PREFIX}/last-asked/${slackUserId}`;
    const lastAskedAt = z.string().safeParse(await deps.kv.get(lastAskedKey)).data;
    const decision = decideAsk({
      settings: deps.settings.ask,
      alreadyAsked: (await deps.kv.get(askedKey)) !== undefined,
      lastAskedAt: lastAskedAt === undefined ? undefined : new Date(lastAskedAt),
      now: deps.now(),
      sample: askSample(design, slackUserId),
    });
    if (!decision.ask) {
      return decision.reason;
    }

    // Saved before sending: a send that fails halfway must not lead to a second one.
    const now = deps.now().toISOString();
    await deps.kv.put(askedKey, now);
    await deps.kv.put(lastAskedKey, now);
    await sendAsk(deps, slack, { work, headline: designHeadline(work, ticketTitle), slackUserId });
    return "asked";
  });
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
}

/** True when the message is an ask, even if the answer is not stored. */
async function answerAsk(
  deps: IFeedbackDeps,
  target: IAskTarget,
  change: (ask: Ask) => Ask,
): Promise<boolean> {
  const key = askKey(target.channelId, target.messageTs);
  return withLock(key, async () => {
    const stored = askSchema.safeParse(await deps.kv.get(key)).data;
    if (stored === undefined) {
      return false;
    }

    const ask = change(stored);
    if (!deps.settings.enabled || stored.slackUserId !== target.slackUserId || ask === stored) {
      return true;
    }

    await deps.kv.put(key, ask);
    const comment = ask.comments.map((entry) => entry.text).join("\n\n");
    await deps.save({
      ...ask.work,
      schemaVersion: 1,
      id: `slack:${target.channelId}:${target.messageTs}`,
      source: "slack_rating",
      person: { system: "slack", id: ask.slackUserId },
      score: ask.score,
      comment: comment === "" ? null : comment,
      url: null,
      createdAt: deps.now().toISOString(),
    });

    await showSaved(deps, target, ask);
    return true;
  });
}

/** Best effort: the record is already stored, so a failed message update loses nothing. */
async function showSaved(deps: IFeedbackDeps, target: IAskTarget, ask: Ask): Promise<void> {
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

/** Screen names end in their version, so a redrawn design can be asked about again. */
function designKey(work: FeedbackWork): string {
  const names = work.screens.map((screen) => screen.name).sort();
  const digest = createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 12);
  return `${subjectKey(work.subject)}/${digest}`;
}

function workKey(subject: string): string {
  return `${PREFIX}/work/${subject}`;
}

function askKey(channelId: string, ts: string): string {
  return `${PREFIX}/ask/${channelId}/${ts}`;
}

function cleanComment(deps: IFeedbackDeps, text: string): string {
  return redactPrivate(deps.clean(text, MAX_COMMENT_CHARS)).trim();
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
