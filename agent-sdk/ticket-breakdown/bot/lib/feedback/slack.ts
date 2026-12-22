import { type FeedbackTicket, type FeedbackWork, MAX_SCORE } from "./record.js";

const SCORE_ACTION = /^feedback_score_(\d{1,2})$/;
const BUTTONS_PER_ROW = 5;
const MAX_TITLE_CHARS = 150;
/** Slack rejects a section with more than 3,000 characters. */
const MAX_SECTION_CHARS = 2_900;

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
    lookupByEmail(input: { email: string }): Promise<{
      user?: { id?: string; is_bot?: boolean; deleted?: boolean };
    }>;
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

export interface IAnswer {
  score: number | null;
  commented: boolean;
}

export interface IAskMessage {
  text: string;
  blocks: FeedbackBlock[];
}

export function askMessage(
  work: Pick<FeedbackWork, "subject" | "title" | "tickets">,
  answer: IAnswer,
): IAskMessage {
  const { subject, title, tickets } = work;
  const count = tickets.length === 1 ? "1 ticket" : `${tickets.length} tickets`;
  const headline =
    `The ticket breakdown agent split ${link(`${subject.key}: ${shorten(title)}`, subject.url)} ` +
    `into ${count}:`;
  const question = [
    `How good a job did it do, out of ${MAX_SCORE}?`,
    "Pick a score, then reply in this thread with what it could have done better.",
  ].join("\n");
  const lines = [headline, ...tickets.map(ticketLine)];

  const blocks: FeedbackBlock[] = [...sections(lines), section(question)];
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

  return { text: [...lines, question].join("\n"), blocks };
}

export function scoreFromAction(actionId: string): number | undefined {
  const score = Number(SCORE_ACTION.exec(actionId)?.[1]);
  return score >= 1 && score <= MAX_SCORE ? score : undefined;
}

function ticketLine({ key, title, url }: FeedbackTicket): string {
  return key === null
    ? `• ${escape(shorten(title))} (new)`
    : `• ${link(`${key}: ${shorten(title)}`, url)}`;
}

function shorten(title: string): string {
  const line = title.replace(/\s+/g, " ").trim();
  return line.length <= MAX_TITLE_CHARS ? line : `${line.slice(0, MAX_TITLE_CHARS - 1)}…`;
}

function link(label: string, url: string | null): string {
  return url === null ? escape(label) : `<${url}|${escape(label)}>`;
}

/** Titles come from Jira and the model. Escaping stops them from adding mentions or links. */
function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function sections(lines: readonly string[]): FeedbackBlock[] {
  const chunks: string[] = [];
  for (const line of lines) {
    const joined = `${chunks.at(-1) ?? ""}\n${line}`;
    if (chunks.length === 0 || joined.length > MAX_SECTION_CHARS) {
      chunks.push(line);
    } else {
      chunks[chunks.length - 1] = joined;
    }
  }
  return chunks.map(section);
}

function section(text: string): FeedbackBlock {
  return { type: "section", text: { type: "mrkdwn", text } };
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

function answerStatus({ score, commented }: IAnswer): string | undefined {
  if (score !== null && commented) {
    return `Saved your score of ${score}/${MAX_SCORE} and your comment. Thank you.`;
  }
  if (score !== null) {
    return `Saved your score of ${score}/${MAX_SCORE}. What could it have done better?`;
  }
  return commented ? "Saved your comment. You can still pick a score." : undefined;
}
