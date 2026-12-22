import { MAX_SCORE } from "./record.js";

const SCORE_ACTION = /^feedback_score_(\d{1,2})$/;
const BUTTONS_PER_ROW = 5;

export interface ISlackUser {
  id?: string;
  name?: string;
  real_name?: string;
  is_bot?: boolean;
  deleted?: boolean;
  profile?: { display_name?: string; real_name?: string };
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
    info(input: { user: string }): Promise<{ user?: ISlackUser }>;
    list(input: { limit: number; cursor?: string }): Promise<{
      members?: ISlackUser[];
      response_metadata?: { next_cursor?: string };
    }>;
  };
  filesUploadV2(input: {
    channel_id: string;
    filename: string;
    content: string;
    initial_comment: string;
  }): Promise<unknown>;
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

/** `headline` is Slack mrkdwn that names the work. Build it from trusted values only. */
export function askMessage(
  headline: string,
  answer: { score: number | null; commented: boolean },
): IAskMessage {
  const text = [
    headline,
    `How good was the agent's suggestion, out of ${MAX_SCORE}?`,
    "Pick a score, then reply in this thread with what it could have done better.",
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

function answerStatus(answer: { score: number | null; commented: boolean }): string | undefined {
  if (answer.score !== null && answer.commented) {
    return `Saved your score of ${answer.score}/${MAX_SCORE} and your comment. Thank you.`;
  }
  if (answer.score !== null) {
    return `Saved your score of ${answer.score}/${MAX_SCORE}. What could it have done better?`;
  }
  return answer.commented ? "Saved your comment. You can still pick a score." : undefined;
}
