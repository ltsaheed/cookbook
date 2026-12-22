import { type FeedbackWork, MAX_SCORE } from "./record.js";

export interface ISlackUser {
  id?: string;
  is_bot?: boolean;
  deleted?: boolean;
}

/** The Slack Web API methods this feature calls. */
export interface ISlackClient {
  chat: {
    postMessage(input: {
      channel: string;
      text: string;
      blocks: FeedbackBlock[];
      unfurl_links: boolean;
    }): Promise<{ channel?: string; ts?: string }>;
    update(input: {
      channel: string;
      ts: string;
      text: string;
      blocks: FeedbackBlock[];
    }): Promise<unknown>;
  };
  users: {
    lookupByEmail(input: { email: string }): Promise<{ user?: ISlackUser }>;
  };
}

export interface IAskMessage {
  text: string;
  blocks: FeedbackBlock[];
}

interface IAnswer {
  score: number | null;
  commented: boolean;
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

const SCORE_ACTION = /^feedback_score_(\d{1,2})$/;
const BUTTONS_PER_ROW = 5;
const MAX_TITLE_CHARS = 120;
/** Keeps the message under Slack's 3,000 characters a section. */
const MAX_LISTED_SCREENS = 5;

/** Slack mrkdwn that names the request and links every screen. */
export function designHeadline(
  work: Pick<FeedbackWork, "subject" | "screens">,
  ticketTitle: string | undefined,
): string {
  const { subject, screens } = work;
  const source =
    subject.type === "ticket"
      ? link(subject.url, ticketLabel(subject.key, ticketTitle))
      : link(subject.url, "your Slack request");
  const lines = screens
    .slice(0, MAX_LISTED_SCREENS)
    .map((screen) => `• ${link(screen.url, screen.name)}`);
  const hidden = screens.length - lines.length;
  if (hidden > 0) {
    lines.push(`• and ${hidden} more in Figma`);
  }
  return [`The UI design for ${source} is ready:`, ...lines].join("\n");
}

export function askMessage(headline: string, answer: IAnswer): IAskMessage {
  const text = [
    headline,
    "",
    `*How good is it, out of ${MAX_SCORE}?*`,
    "Pick a score, then reply in this thread with what it could have done better. " +
      "To ask for a design, send a new message instead.",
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

  const status = answerStatus(answer);
  if (status !== undefined) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: status }] });
  }

  return { text, blocks };
}

export function scoreFromAction(actionId: string): number | undefined {
  const score = Number(SCORE_ACTION.exec(actionId)?.[1]);
  return score >= 1 && score <= MAX_SCORE ? score : undefined;
}

function ticketLabel(key: string, title: string | undefined): string {
  const short = (title ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS);
  return short === "" ? key : `${key}: ${short}`;
}

/** Escaping `<` stops a ticket title from adding a link or notifying a channel. */
function link(url: string | null, label: string): string {
  const safeLabel = label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return url !== null && /^https:\/\/[^\s<>|]+$/.test(url) ? `<${url}|${safeLabel}>` : safeLabel;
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

function answerStatus(answer: IAnswer): string | undefined {
  if (answer.score !== null && answer.commented) {
    return `Saved your score of ${answer.score}/${MAX_SCORE} and your comment. Thank you.`;
  }
  if (answer.score !== null) {
    return `Saved your score of ${answer.score}/${MAX_SCORE}. What could it have done better?`;
  }
  return answer.commented ? "Saved your comment. You can still pick a score." : undefined;
}
