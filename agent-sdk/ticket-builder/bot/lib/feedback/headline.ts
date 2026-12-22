import type { FeedbackWork } from "./record.js";

const MAX_TITLE_CHARS = 150;

/** Slack mrkdwn that names the ticket and its pull request. Titles are escaped, untrusted text. */
export function askHeadline(
  work: Pick<FeedbackWork, "ticket" | "subject">,
  closed: { pullTitle: string; merged: boolean },
): string {
  const { ticket, subject } = work;
  const pullRef = `${subject.repo}#${subject.number}`;
  const outcome = closed.merged ? "Merged" : "Closed without merging";
  return [
    "The ticket builder agent planned this ticket, and its pull request is now closed.",
    `*Ticket:* ${slackLink(ticket.url, titled(ticket.key, ticket.title))}`,
    `*Pull request:* ${slackLink(subject.url, titled(pullRef, closed.pullTitle))}`,
    `*Outcome:* ${outcome}`,
  ].join("\n");
}

function titled(name: string, title: string): string {
  const chars = Array.from(title);
  const short =
    chars.length > MAX_TITLE_CHARS ? `${chars.slice(0, MAX_TITLE_CHARS).join("")}...` : title;
  return short === "" ? name : `${name}: ${short}`;
}

function slackLink(url: string, label: string): string {
  const target = url.replace(/[<>|\s]/g, encodeURIComponent);
  return `<${escapeSlack(target)}|${escapeSlack(label)}>`;
}

function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
