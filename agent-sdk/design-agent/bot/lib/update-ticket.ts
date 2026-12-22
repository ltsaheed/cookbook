import { createHash } from "node:crypto";
import { readScreenRecord, type ScreenRecord } from "./build-screen.js";
import { designConfig, repoForIssue } from "./config.js";
import type { LabelEdit } from "./linear-client.js";
import { isIssueKey } from "./linear-webhook.js";
import type { Deps } from "./runtime.js";
import { cleanComment } from "./untrusted.js";

export type TicketResult =
  | { status: "updated"; issueKey: string; commented: boolean; labels: string[] }
  | { status: "failed"; message: string };

type TicketDeps = Pick<Deps, "linear" | "kv">;

/** Ends every comment this agent posts. The account it posts from can belong to a person. */
const OWN_COMMENT = /`design-agent:[0-9a-f]{12}`\s*$/;
const MAX_COMMENT_CHARS = 4_000;

/** A run that a ticket started can only write to that ticket. */
export function boundIssueKey(continuationKey: string | null | undefined, issueKey: string): string {
  return isIssueKey(continuationKey) ? continuationKey : issueKey;
}

export function isOwnComment(body: string): boolean {
  return OWN_COMMENT.test(body);
}

export async function recordDesign(
  deps: TicketDeps,
  input: { issueKey: string; screens: string[]; summary: string },
): Promise<TicketResult> {
  const repo = repoForIssue(input.issueKey);
  if (repo === undefined) {
    return { status: "failed", message: "No configured repository uses this issue's team" };
  }

  const records: ScreenRecord[] = [];
  for (const screen of input.screens) {
    const record = await readScreenRecord(deps.kv, repo.repo, screen);
    if (record === undefined) {
      return { status: "failed", message: `build_ui has not drawn a screen called ${screen}` };
    }
    records.push(record);
  }

  const tokens = new Map(
    records.flatMap((record) => record.tokens.map((token) => [token.name, token.code])),
  );
  const styles = new Set(records.flatMap((record) => record.textStyles));
  const body = [
    "**UI design ready for review**",
    "",
    ...records.map((record) => `- [${record.name}](${record.url})`),
    "",
    cleanComment(input.summary, MAX_COMMENT_CHARS),
    "",
    `**For the build** (${repo.stack.framework})`,
    "",
    ...[...tokens].map(([name, code]) => `- ${name}: \`${code}\``),
    `- Text styles: ${[...styles].join(", ")}`,
  ].join("\n");
  return updateTicket(deps, input.issueKey, body, {
    add: [designConfig.labels.ready],
    remove: [designConfig.labels.required],
  });
}

export async function askOnTicket(
  deps: TicketDeps,
  input: { issueKey: string; question: string },
): Promise<TicketResult> {
  if (repoForIssue(input.issueKey) === undefined) {
    return { status: "failed", message: "No configured repository uses this issue's team" };
  }

  const { required } = designConfig.labels;
  const body = [
    "**The UI design needs an answer first**",
    "",
    cleanComment(input.question, MAX_COMMENT_CHARS),
    "",
    `Update the issue, then add the \`${required}\` label again.`,
  ].join("\n");
  return updateTicket(deps, input.issueKey, body, { add: [], remove: [required] });
}

async function updateTicket(
  deps: TicketDeps,
  issueKey: string,
  body: string,
  edit: LabelEdit,
): Promise<TicketResult> {
  const marker = `design-agent:${createHash("sha256").update(body).digest("hex").slice(0, 12)}`;
  try {
    const comments = await deps.linear.readComments(issueKey);
    const isRepeat = comments.some((comment) => comment.includes(marker));
    if (!isRepeat) {
      await deps.linear.comment(issueKey, `${body}\n\n\`${marker}\``);
    }

    await deps.linear.editLabels(issueKey, edit);
    const { labels } = await deps.linear.readTicket(issueKey);
    const missing = edit.add.filter((label) => !labels.includes(label));
    return missing.length === 0
      ? { status: "updated", issueKey, commented: !isRepeat, labels }
      : {
          status: "failed",
          message: `The comment is posted, but Linear did not add the label ${missing.join(", ")}. Check that it exists for this team.`,
        };
  } catch (error) {
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}
