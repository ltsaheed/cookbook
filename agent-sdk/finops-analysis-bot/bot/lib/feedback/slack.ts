import type { IDailyReport } from "../metrics.js";
import { countOf, formatUsd } from "../money.js";
import { slackText } from "../slack-text.js";
import { businessLabel } from "../theme.js";
import { MAX_SCORE } from "./record.js";

/** The Slack Web API methods this feature calls. */
export interface IFeedbackSlack {
  chat: {
    getPermalink(input: { channel: string; message_ts: string }): Promise<{ permalink?: string }>;
    postMessage(input: {
      channel: string;
      thread_ts?: string;
      text: string;
      blocks: FeedbackBlock[];
      unfurl_links: boolean;
    }): Promise<{ channel?: string; ts?: string }>;
    postEphemeral(input: {
      channel: string;
      thread_ts: string;
      user: string;
      text: string;
    }): Promise<unknown>;
    update(input: {
      channel: string;
      ts: string;
      text: string;
      blocks: FeedbackBlock[];
    }): Promise<unknown>;
  };
}

type ScoreButton = {
  type: "button";
  action_id: string;
  text: { type: "plain_text"; text: string };
  value: string;
};

type FeedbackBlock =
  | { type: "section"; text: { type: "mrkdwn"; text: string } }
  | { type: "actions"; block_id: string; elements: ScoreButton[] }
  | { type: "context"; elements: { type: "mrkdwn"; text: string }[] };

export interface IAskMessage {
  text: string;
  blocks: FeedbackBlock[];
}

export type AskPlace = "direct-message" | "report-thread";

const SCORE_ACTION = /^feedback_score_(\d{1,2})$/;
const BUTTONS_PER_ROW = 5;
/** What a reply in the report thread starts with to count as feedback. */
const COMMENT_PREFIX = /^\s*(?:<@[A-Z0-9]+>\s*)?feedback:\s*/i;

const HOW_TO_COMMENT: Record<AskPlace, string> = {
  "direct-message": "Pick a score, then reply here with what it could have done better.",
  "report-thread":
    "Pick a score. To say more, reply in this thread and start with `feedback:`. " +
    "Other replies are not treated as an answer to this message.",
};

/** Slack mrkdwn that names the report and its headline numbers. */
export function reportHeadline(report: IDailyReport, reportUrl: string): string {
  const name = slackText(businessLabel(report.businessId));
  const turns = countOf(report.turnCount, "turn");
  const sessions = countOf(report.sessionCount, "session");
  return [
    `*How useful was this FinOps report?* ${name}, ${report.reportDate} (one full UTC day)`,
    `Total spend: ${formatUsd(report.turnSpendCents)} across ${turns} and ${sessions}`,
    `Failed spend: ${formatUsd(report.failureSpendCents)} (${report.failureShare} of total)`,
    `<${reportUrl}|Open the report>`,
  ].join("\n");
}

/** `headline` is Slack mrkdwn. Build it with `reportHeadline`. */
export function askMessage(headline: string, place: AskPlace, status?: string): IAskMessage {
  const text = [
    headline,
    `How good a job did it do, out of ${MAX_SCORE}?`,
    HOW_TO_COMMENT[place],
  ].join("\n");
  const blocks: FeedbackBlock[] = [{ type: "section", text: { type: "mrkdwn", text } }];

  for (let first = 1; first <= MAX_SCORE; first += BUTTONS_PER_ROW) {
    const last = Math.min(first + BUTTONS_PER_ROW - 1, MAX_SCORE);
    blocks.push({
      type: "actions",
      block_id: `feedback_scores_${first}`,
      elements: scoreButtons(first, last),
    });
  }
  if (status !== undefined) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: status }] });
  }

  return { text, blocks };
}

export function savedStatus(answer: { score: number | null; commented: boolean }): string {
  if (answer.score === null) {
    return "Saved your comment. You can still pick a score.";
  }
  const saved = `Saved your score of ${answer.score}/${MAX_SCORE}`;
  return answer.commented
    ? `${saved} and your comment. Thank you.`
    : `${saved}. What could it have done better?`;
}

export function scoreFromAction(actionId: string): number | undefined {
  const score = Number(SCORE_ACTION.exec(actionId)?.[1]);
  return score >= 1 && score <= MAX_SCORE ? score : undefined;
}

/** The text after `feedback:`, or undefined when the reply does not start with it. */
export function commentFromReply(text: string): string | undefined {
  return COMMENT_PREFIX.test(text) ? text.replace(COMMENT_PREFIX, "") : undefined;
}

function scoreButtons(first: number, last: number): ScoreButton[] {
  const buttons: ScoreButton[] = [];
  for (let score = first; score <= last; score += 1) {
    buttons.push({
      type: "button",
      action_id: `feedback_score_${score}`,
      text: { type: "plain_text", text: String(score) },
      value: String(score),
    });
  }
  return buttons;
}
