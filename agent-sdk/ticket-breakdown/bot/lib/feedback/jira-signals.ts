import type { IJiraActivity } from "../jira.js";
import type { FeedbackRecord, FeedbackTicket, FeedbackWork } from "./record.js";

export type JiraSignal = Pick<
  FeedbackRecord,
  "id" | "source" | "person" | "comment" | "outcome" | "tickets" | "url" | "createdAt"
>;

interface ISignalInput {
  work: FeedbackWork;
  /** Identifies the breakdown, so a later check replaces its outcome. */
  workId: string;
  activity: IJiraActivity;
  now: Date;
  /** This is the last check, so it is time to say that nothing was created. */
  final: boolean;
}

/** Read feedback out of what people did in Jira after a breakdown was delivered. */
export function jiraSignals(input: ISignalInput): JiraSignal[] {
  const outcome = ticketOutcome(input);
  const comments = ticketComments(input);
  return outcome === undefined ? comments : [...comments, outcome];
}

function ticketComments({ work, workId, activity }: ISignalInput): JiraSignal[] {
  const { subject, tickets, deliveredAt } = work;
  return activity.comments
    .filter(({ text, createdAt }) => text.trim() !== "" && createdAt > new Date(deliveredAt))
    .map((comment) => ({
      id: `jira:comment:${comment.id}:${workId}`,
      source: "ticket_comment",
      person: { system: "jira", id: comment.authorId },
      comment: comment.text,
      outcome: null,
      tickets,
      url: subject.url === null ? null : `${subject.url}?focusedCommentId=${comment.id}`,
      createdAt: comment.createdAt.toISOString(),
    }));
}

function ticketOutcome(input: ISignalInput): JiraSignal | undefined {
  const { work, workId, activity, now, final } = input;
  const suggested = work.tickets.filter((ticket) => ticket.key === null);
  if (suggested.length === 0) {
    return undefined;
  }

  const keys = new Map(activity.children.map((child) => [normalize(child.title), child.key]));
  const tickets = work.tickets.map((ticket) => withCreatedKey(ticket, keys, work.subject.url));
  const missing = tickets.filter((ticket) => ticket.key === null).length;
  if (missing === suggested.length && !final) {
    return undefined;
  }

  return {
    id: `jira:outcome:${workId}`,
    source: "ticket_outcome",
    person: null,
    comment: null,
    outcome: outcomeFor(missing, suggested.length),
    tickets,
    url: work.subject.url,
    createdAt: now.toISOString(),
  };
}

function outcomeFor(missing: number, suggested: number): FeedbackRecord["outcome"] {
  if (missing === 0) {
    return "all_created";
  }
  return missing === suggested ? "none_created" : "some_created";
}

function withCreatedKey(
  ticket: FeedbackTicket,
  keys: ReadonlyMap<string, string>,
  parentUrl: string | null,
): FeedbackTicket {
  const key = ticket.key ?? keys.get(normalize(ticket.title));
  if (ticket.key !== null || key === undefined) {
    return ticket;
  }
  return { ...ticket, key, url: parentUrl && parentUrl.replace(/[^/]+$/, key) };
}

function normalize(title: string): string {
  return title.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}
