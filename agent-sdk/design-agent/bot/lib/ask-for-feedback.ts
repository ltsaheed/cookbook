import type { HostKvApi, SessionInfo } from "@grok/agent-sdk";
import { slackThreadPermalink } from "@grok/agent-sdk/channels/slack";
import { readScreenRecord } from "./build-screen.js";
import { repoForIssue } from "./config.js";
import {
  addDrawnScreen,
  readLabeller,
  readSlackRequester,
  slackThreadOf,
  takeDrawnScreens,
} from "./design-requests.js";
import type { IFeedback } from "./feedback/collect.js";
import type { Requester } from "./feedback/person.js";
import type { FeedbackScreen } from "./feedback/record.js";
import type { ILinearClient } from "./linear-client.js";

export interface IAskContext {
  kv: HostKvApi;
  feedback: IFeedback;
  session: Pick<SessionInfo, "id" | "auth" | "purpose">;
}

/** Remember a screen drawn for a Slack message, for the ask after the final reply. */
export async function trackSlackScreen(
  ctx: Omit<IAskContext, "feedback">,
  screen: string,
  drawn: FeedbackScreen,
): Promise<void> {
  if (ctx.session.purpose !== "eval" && slackThreadOf(ctx.session) !== undefined) {
    const { name, version, url } = drawn;
    await addDrawnScreen(ctx.kv, ctx.session.id, { screen, name, version, url });
  }
}

/** Ask about a design that is now on its ticket. A failure never fails the design. */
export async function askAboutTicket(
  ctx: IAskContext & { linear: ILinearClient },
  input: { issueKey: string; screens: readonly string[] },
): Promise<void> {
  if (ctx.session.purpose === "eval") {
    return;
  }

  try {
    // The ticket covers these screens, so the Slack thread must not be asked about them too.
    await takeDrawnScreens(ctx.kv, ctx.session.id);

    const ticket = await ctx.linear.readTicket(input.issueKey);
    const screens = await readScreens(ctx.kv, input);
    const people = await ticketPeople(ctx, input.issueKey, ticket.creatorId);
    await ctx.feedback.designReady({
      run: { id: ctx.session.id },
      subject: { type: "ticket", tracker: "linear", key: input.issueKey, url: ticket.url },
      screens,
      ticketTitle: ticket.title,
      people,
    });
  } catch (error) {
    logFailure(error);
  }
}

/** Ask about screens drawn for a Slack message that has no ticket. */
export async function askAboutSlackRequest(ctx: IAskContext): Promise<void> {
  const thread = slackThreadOf(ctx.session);
  if (thread === undefined || ctx.session.purpose === "eval") {
    return;
  }

  try {
    const screens = await takeDrawnScreens(ctx.kv, ctx.session.id);
    const requester = await readSlackRequester(ctx.kv, thread);
    if (screens.length === 0 || requester === undefined) {
      return;
    }

    const { channelId, threadTs } = thread;
    await ctx.feedback.designReady({
      run: { id: ctx.session.id },
      subject: { type: "slack_thread", channelId, threadTs, url: slackThreadPermalink(thread) },
      screens,
      people: [{ system: "slack", id: requester }],
    });
  } catch (error) {
    logFailure(error);
  }
}

async function readScreens(
  kv: HostKvApi,
  input: { issueKey: string; screens: readonly string[] },
): Promise<FeedbackScreen[]> {
  const repo = repoForIssue(input.issueKey)?.repo ?? "";
  const records = await Promise.all(
    input.screens.map((screen) => readScreenRecord(kv, repo, screen)),
  );
  return records.flatMap((record) =>
    record === undefined
      ? []
      : [{ name: record.name, version: record.version, url: record.url }],
  );
}

/** Best match first: who asked in Slack, who added the label, then who created the issue. */
async function ticketPeople(
  ctx: IAskContext & { linear: ILinearClient },
  issueKey: string,
  creatorId: string | null,
): Promise<Requester[]> {
  const thread = slackThreadOf(ctx.session);
  const slackUserId = thread === undefined ? undefined : await readSlackRequester(ctx.kv, thread);
  if (slackUserId !== undefined) {
    return [{ system: "slack", id: slackUserId }];
  }

  const linearIds = new Set([await readLabeller(ctx.kv, issueKey), creatorId ?? undefined]);
  return [...linearIds].flatMap((id) =>
    id === undefined
      ? []
      : [{ system: "linear" as const, id, email: () => ctx.linear.readUserEmail(id) }],
  );
}

function logFailure(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.info("[design-agent] feedback-ask-failed", { error: reason });
}
