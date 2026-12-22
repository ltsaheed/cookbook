import type { HostMcpRegistry } from "@grok/agent-sdk";
import { z } from "zod";
import type { IFeedback, ITicketComment } from "./feedback/collect.js";
import { pullFromUrl } from "./feedback/github-events.js";
import { readComments, readIssue } from "./linear.js";
import { boundIssueKey } from "./parse-event.js";
import type { ActuateResult, LabelChange, TrackerConfig } from "./types.js";

interface ITrackInput {
  feedback: Pick<IFeedback, "ticketClaimed" | "ticketReleased" | "pullLinked">;
  mcp: HostMcpRegistry;
  tracker: TrackerConfig;
  change: LabelChange;
  result: ActuateResult;
  issueKey: string;
  continuationKey?: string | null;
  sessionId: string;
  pullRequestUrl?: string;
}

const issueSchema = z.object({ title: z.string(), url: z.url({ protocol: /^https$/ }) });

/** The build tools end each comment they post with one of these. */
const OWN_COMMENT = /`ticket-builder:(?:record|drop|restore):[A-Z0-9-]+`\s*$/;

/** Keep the feedback feature informed about a build step that worked. Never throws. */
export async function trackBuild(input: ITrackInput): Promise<void> {
  const { change, feedback, tracker } = input;
  if (input.result.status !== "acted" || tracker.kind === "none") {
    return;
  }

  const key = boundIssueKey(input.continuationKey, input.issueKey);
  switch (change.action) {
    case "claim": {
      const read = await readIssue(input.mcp, tracker.readConnection, key);
      const issue = read.ok ? issueSchema.safeParse(read.issue).data : undefined;
      if (issue === undefined) {
        console.warn("[ticket-builder] feedback-track-failed", { ticket: key });
        return;
      }
      await feedback.ticketClaimed({
        run: { id: input.sessionId, url: null },
        ticket: { type: "ticket", tracker: tracker.kind, key, url: issue.url, title: issue.title },
      });
      return;
    }
    case "record": {
      const pull = pullFromUrl(input.pullRequestUrl ?? "");
      if (pull !== undefined) {
        await feedback.pullLinked(pull, [key]);
      }
      return;
    }
    case "abort":
      // `drop` comes before a claim, so it has nothing to release.
      if (change.abort === "restore") {
        await feedback.ticketReleased(key);
      }
      return;
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** Comments on the issue that a person wrote. The agent's own carry a marker. */
export async function humanTicketComments(
  mcp: HostMcpRegistry,
  tracker: TrackerConfig,
  issueKey: string,
): Promise<ITicketComment[]> {
  if (tracker.kind === "none") {
    return [];
  }
  const read = await readComments(mcp, tracker.readConnection, issueKey);
  if (!read.ok) {
    throw new Error(read.message);
  }
  return read.comments.flatMap(({ id, authorId, body, createdAt }) =>
    id === undefined || authorId === undefined || createdAt === undefined || OWN_COMMENT.test(body)
      ? []
      : [{ id, authorId, body, createdAt }],
  );
}
