import { z } from "zod";
import {
  type FeedbackOutcome,
  type FeedbackRecord,
  type PullSubject,
  subjectKey,
} from "./record.js";

const userSchema = z.object({ login: z.string().min(1), type: z.string().optional() });

const repositorySchema = z.object({ full_name: z.string().min(1) });

const commentSchema = z.object({
  id: z.number(),
  body: z.string().nullish(),
  html_url: z.string().optional(),
  created_at: z.string().optional(),
  user: userSchema.nullish(),
});

const pullSchema = z.object({ number: z.number().int().positive() });

const issueCommentSchema = z.object({
  action: z.literal("created"),
  repository: repositorySchema,
  issue: pullSchema.extend({ pull_request: z.object({}) }),
  comment: commentSchema,
});

const reviewCommentSchema = z.object({
  action: z.literal("created"),
  repository: repositorySchema,
  pull_request: pullSchema,
  comment: commentSchema,
});

const reviewSchema = z.object({
  action: z.literal("submitted"),
  repository: repositorySchema,
  pull_request: pullSchema,
  review: commentSchema.omit({ created_at: true }).extend({
    state: z.string(),
    submitted_at: z.string().nullish(),
  }),
});

const closedSchema = z.object({
  action: z.literal("closed"),
  repository: repositorySchema,
  pull_request: pullSchema.extend({
    merged: z.boolean().nullish(),
    closed_at: z.string().nullish(),
    title: z.string(),
    user: userSchema.nullish(),
  }),
  sender: userSchema.nullish(),
});

const pullTextSchema = z.object({
  repository: repositorySchema,
  pull_request: pullSchema.extend({
    title: z.string(),
    head: z.object({ ref: z.string() }),
  }),
});

const TICKET_KEY = /(?<![a-z0-9])[a-z][a-z0-9]{0,9}-\d+(?![a-z0-9])/gi;
/** Each key found costs one lookup. */
const MAX_TICKET_KEYS = 5;
const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:[/?#]|$)/;

export type GitHubActor = z.infer<typeof userSchema>;

/** Webhook events to subscribe to for pull request feedback. */
export const FEEDBACK_WEBHOOK_EVENTS = [
  "issue_comment",
  "pull_request_review_comment",
  "pull_request_review",
  "pull_request",
] as const;

export interface IGitHubFeedback {
  id: string;
  subject: PullSubject;
  source: FeedbackRecord["source"];
  actor: GitHubActor | undefined;
  comment: string | null;
  outcome: FeedbackOutcome | null;
  url: string | null;
  createdAt: string | undefined;
  /** Set on outcomes only. */
  closedPull: { title: string; author: GitHubActor | undefined } | undefined;
}

/** Read feedback out of a GitHub webhook body. Undefined when the event carries none. */
export function parseGitHubFeedback(
  eventName: string,
  payload: unknown,
): IGitHubFeedback | undefined {
  switch (eventName) {
    case "issue_comment": {
      const event = issueCommentSchema.safeParse(payload).data;
      return event && fromComment("pr_comment", event.repository.full_name, event.issue, event);
    }
    case "pull_request_review_comment": {
      const event = reviewCommentSchema.safeParse(payload).data;
      return (
        event &&
        fromComment("pr_review_comment", event.repository.full_name, event.pull_request, event)
      );
    }
    case "pull_request_review":
      return fromReview(payload);
    case "pull_request":
      return fromClosed(payload);
    default:
      return undefined;
  }
}

/** True for bots, the agent's own account, and logins listed in the settings. */
export function isAutomation(
  actor: GitHubActor,
  ownLogin: string | null,
  ignoredLogins: readonly string[],
): boolean {
  const login = actor.login.toLowerCase();
  return (
    actor.type === "Bot" ||
    login.endsWith("[bot]") ||
    [ownLogin ?? "", ...ignoredLogins].some((ignored) => ignored.toLowerCase() === login)
  );
}

/**
 * The pull request in a webhook body and the ticket keys it names. The branch comes first, because
 * trackers put the key there. Undefined when it names none.
 */
export function parsePullTickets(
  payload: unknown,
): { subject: PullSubject; ticketKeys: string[] } | undefined {
  const event = pullTextSchema.safeParse(payload).data;
  if (event === undefined) {
    return undefined;
  }
  const { number, title, head } = event.pull_request;
  const keys = `${head.ref}\n${title}`.match(TICKET_KEY) ?? [];
  const ticketKeys = [...new Set(keys.map((key) => key.toUpperCase()))].slice(0, MAX_TICKET_KEYS);
  return ticketKeys.length === 0
    ? undefined
    : { subject: pullSubject(event.repository.full_name, number), ticketKeys };
}

export function pullFromUrl(url: string): PullSubject | undefined {
  const [, repo, number] = PULL_URL.exec(url.trim()) ?? [];
  return repo === undefined ? undefined : pullSubject(repo, Number(number));
}

function pullSubject(repo: string, number: number): PullSubject {
  return {
    type: "pull_request",
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
  };
}

function fromComment(
  source: "pr_comment" | "pr_review_comment",
  repo: string,
  pull: z.infer<typeof pullSchema>,
  event: { comment: z.infer<typeof commentSchema> },
): IGitHubFeedback | undefined {
  const { comment } = event;
  const text = comment.body?.trim() ?? "";
  if (text === "") {
    return undefined;
  }
  return {
    id: `github:${source}:${comment.id}`,
    subject: pullSubject(repo, pull.number),
    source,
    actor: comment.user ?? undefined,
    comment: text,
    outcome: null,
    url: comment.html_url ?? null,
    createdAt: comment.created_at,
    closedPull: undefined,
  };
}

function fromReview(payload: unknown): IGitHubFeedback | undefined {
  const event = reviewSchema.safeParse(payload).data;
  const outcome = event && reviewOutcome(event.review.state);
  if (event === undefined || outcome === undefined) {
    return undefined;
  }
  const text = event.review.body?.trim() ?? "";
  // GitHub wraps inline comments in an empty "commented" review. Those arrive on their own.
  if (outcome === "commented" && text === "") {
    return undefined;
  }
  return {
    id: `github:pr_review:${event.review.id}`,
    subject: pullSubject(event.repository.full_name, event.pull_request.number),
    source: "pr_review",
    actor: event.review.user ?? undefined,
    comment: text === "" ? null : text,
    outcome,
    url: event.review.html_url ?? null,
    createdAt: event.review.submitted_at ?? undefined,
    closedPull: undefined,
  };
}

function reviewOutcome(state: string): FeedbackOutcome | undefined {
  switch (state.toLowerCase()) {
    case "approved":
      return "approved";
    case "changes_requested":
      return "changes_requested";
    case "commented":
      return "commented";
    default:
      return undefined;
  }
}

function fromClosed(payload: unknown): IGitHubFeedback | undefined {
  const event = closedSchema.safeParse(payload).data;
  if (event === undefined) {
    return undefined;
  }
  const subject = pullSubject(event.repository.full_name, event.pull_request.number);
  return {
    // One outcome per pull request: closing it again after a reopen replaces the record.
    id: `github:pr_outcome:${subjectKey(subject)}`,
    subject,
    source: "pr_outcome",
    actor: event.sender ?? undefined,
    comment: null,
    outcome: event.pull_request.merged === true ? "merged" : "closed_unmerged",
    url: subject.url,
    createdAt: event.pull_request.closed_at ?? undefined,
    closedPull: {
      title: event.pull_request.title,
      author: event.pull_request.user ?? undefined,
    },
  };
}
