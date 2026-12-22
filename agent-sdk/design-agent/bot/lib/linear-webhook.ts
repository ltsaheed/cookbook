import type { ITicketComment } from "./feedback/collect.js";

export type WebhookParseResult =
  /** `labelledBy` is a Linear user ID, or null when an app or a rule added the label. */
  | { ok: true; kind: "design"; issueKey: string; labelledBy: string | null }
  | { ok: true; kind: "comment"; comment: ITicketComment }
  | { ok: false; reason: "ignored" | "stale" };

// Linear recommends one minute. Hosting can start the agent after it accepts
// the delivery, so allow for that.
const REPLAY_WINDOW_MS = 5 * 60_000;

const ISSUE_KEY = /^[A-Z][A-Z0-9]{0,9}-\d+$/;

/** Only a delivery that has just added the label starts a run. A comment is only feedback. */
export function parseLinearWebhook(
  body: unknown,
  options: { label: string; teams: readonly string[]; nowMs: number },
): WebhookParseResult {
  if (!isRecord(body)) {
    return { ok: false, reason: "ignored" };
  }

  const sentAt = body.webhookTimestamp;
  if (typeof sentAt !== "number" || !(Math.abs(options.nowMs - sentAt) <= REPLAY_WINDOW_MS)) {
    return { ok: false, reason: "stale" };
  }

  if (body.type === "Comment") {
    const comment = parseComment(body);
    return comment !== undefined && isTeamIssue(comment.issueKey, options.teams)
      ? { ok: true, kind: "comment", comment }
      : { ok: false, reason: "ignored" };
  }

  const issueKey = isRecord(body.data) ? body.data.identifier : undefined;
  if (body.type !== "Issue" || !isIssueKey(issueKey) || !labelWasAdded(body, options.label)) {
    return { ok: false, reason: "ignored" };
  }
  return isTeamIssue(issueKey, options.teams)
    ? { ok: true, kind: "design", issueKey, labelledBy: humanActorId(body) }
    : { ok: false, reason: "ignored" };
}

export function formatDesignPrompt(issueKey: string): string {
  return `Design the UI for Linear issue ${issueKey}. Read the issue with read_ticket first.`;
}

export function isIssueKey(value: unknown): value is string {
  return typeof value === "string" && ISSUE_KEY.test(value);
}

function isTeamIssue(issueKey: string, teams: readonly string[]): boolean {
  return teams.includes(issueKey.slice(0, issueKey.lastIndexOf("-")));
}

/** A comment a person wrote or edited on an issue. Apps and synced comments are left out. */
function parseComment(body: Record<string, unknown>): ITicketComment | undefined {
  const data = isRecord(body.data) ? body.data : {};
  const issueKey = isRecord(data.issue) ? data.issue.identifier : undefined;
  const authorId = data.userId;
  const isPerson =
    humanActorId(body) !== null && isAbsent(data.botActor) && isAbsent(data.externalUserId);
  if (
    (body.action !== "create" && body.action !== "update") ||
    !isPerson ||
    !isIssueKey(issueKey) ||
    typeof data.id !== "string" ||
    typeof authorId !== "string" ||
    typeof data.body !== "string" ||
    typeof data.createdAt !== "string"
  ) {
    return undefined;
  }

  return {
    id: data.id,
    issueKey,
    authorId,
    body: data.body,
    url: typeof body.url === "string" ? body.url : null,
    createdAt: data.createdAt,
  };
}

function humanActorId(body: Record<string, unknown>): string | null {
  const { actor } = body;
  return isRecord(actor) && actor.type === "user" && typeof actor.id === "string" ? actor.id : null;
}

function isAbsent(value: unknown): boolean {
  return value === undefined || value === null;
}

function labelWasAdded(body: Record<string, unknown>, label: string): boolean {
  const data = isRecord(body.data) ? body.data : {};
  const labels = Array.isArray(data.labels) ? data.labels.filter(isRecord) : [];
  const trigger = labels.find((entry) => entry.name === label);
  if (trigger === undefined) {
    return false;
  }
  if (body.action === "create") {
    return true;
  }

  const previous = isRecord(body.updatedFrom) ? body.updatedFrom.labelIds : undefined;
  return body.action === "update" && Array.isArray(previous) && !previous.includes(trigger.id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
