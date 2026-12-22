import { z } from "zod";
import {
  type FeedbackOutcome,
  type FeedbackRecord,
  type FeedbackSubject,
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
    head: z.object({ sha: z.string() }),
  }),
  sender: userSchema.nullish(),
});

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
  subject: FeedbackSubject;
  source: FeedbackRecord["source"];
  actor: GitHubActor | undefined;
  comment: string | null;
  outcome: FeedbackOutcome | null;
  url: string | null;
  createdAt: string | undefined;
  /** Head commit when the pull request closed. Set on outcomes only. */
  closedHeadSha: string | undefined;
}

export interface IPullCommit {
  sha: string;
  author: GitHubActor | null;
  isMerge: boolean;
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

/** True when a person added a commit of their own. Merging another branch in does not count. */
export function hasHumanCommit(
  commits: readonly IPullCommit[],
  agentCommits: readonly string[],
  isAutomated: (actor: GitHubActor) => boolean,
): boolean {
  return commits.some(
    (commit) =>
      !commit.isMerge &&
      !agentCommits.includes(commit.sha) &&
      (commit.author === null || !isAutomated(commit.author)),
  );
}

function pullSubject(repo: string, pull: z.infer<typeof pullSchema>): FeedbackSubject {
  return {
    type: "pull_request",
    repo,
    number: pull.number,
    url: `https://github.com/${repo}/pull/${pull.number}`,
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
    subject: pullSubject(repo, pull),
    source,
    actor: comment.user ?? undefined,
    comment: text,
    outcome: null,
    url: comment.html_url ?? null,
    createdAt: comment.created_at,
    closedHeadSha: undefined,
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
    subject: pullSubject(event.repository.full_name, event.pull_request),
    source: "pr_review",
    actor: event.review.user ?? undefined,
    comment: text === "" ? null : text,
    outcome,
    url: event.review.html_url ?? null,
    createdAt: event.review.submitted_at ?? undefined,
    closedHeadSha: undefined,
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
  const subject = pullSubject(event.repository.full_name, event.pull_request);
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
    closedHeadSha: event.pull_request.head.sha,
  };
}
