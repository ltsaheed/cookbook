import { z } from "zod";
import { SONAR_URL } from "./config.js";

/**
 * The agent lists the issues it fixed in a hidden block in the pull request description (see
 * `bot/instructions.md`). Anyone who can edit the description can change the block, so every value
 * is checked or escaped, and it is only ever shown in a feedback message.
 */
const ISSUE_BLOCK = /<!--\s*sonar-fix-issues\s+([\s\S]*?)-->/;
const UNREADABLE =
  "I could not read which SonarQube issues it addressed. The pull request description lists them.";
const MAX_LISTED = 10;
/** Slack rejects a section over 3,000 characters. The rest of the message needs under 1,000. */
const MAX_LIST_CHARS = 2_000;
const MAX_FILE_CHARS = 120;

const blockSchema = z.object({
  projectKey: z.string().regex(/^[\w.:-]{1,400}$/).optional().catch(undefined),
  issues: z.array(z.unknown()).min(1),
});

const issueSchema = z.object({
  key: z.string().regex(/^[\w-]{1,64}$/).optional().catch(undefined),
  severity: z.string().regex(/^[A-Za-z]{1,20}$/),
  rule: z.string().regex(/^[\w.-]{1,60}:[\w.-]{1,60}$/),
  file: z.string().min(1),
  line: z.number().int().positive().optional().catch(undefined),
});

const pullBodySchema = z.object({ pull_request: z.object({ body: z.string() }) });

/** Slack mrkdwn that lists the SonarQube issues a pull request webhook's description names. */
export function describeFixedIssues(payload: unknown): string {
  const block = parseBlock(pullBodySchema.safeParse(payload).data?.pull_request.body ?? "");
  if (block === undefined) {
    return UNREADABLE;
  }

  const lines: string[] = [];
  let chars = 0;
  for (const entry of block.issues) {
    const issue = issueSchema.safeParse(entry).data;
    if (issue === undefined) {
      continue;
    }
    const line = issueLine(issue, block.projectKey);
    chars += line.length + 1;
    if (lines.length === MAX_LISTED || chars > MAX_LIST_CHARS) {
      break;
    }
    lines.push(line);
  }
  if (lines.length === 0) {
    return UNREADABLE;
  }

  const total = block.issues.length;
  const hidden = total - lines.length;
  if (hidden > 0) {
    lines.push(`• and ${hidden} more, listed in the pull request`);
  }
  return [`It addressed ${total} SonarQube ${total === 1 ? "issue" : "issues"}:`, ...lines].join(
    "\n",
  );
}

function parseBlock(body: string): z.infer<typeof blockSchema> | undefined {
  const json = ISSUE_BLOCK.exec(body)?.[1];
  if (json === undefined) {
    return undefined;
  }
  try {
    return blockSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

function issueLine(issue: z.infer<typeof issueSchema>, projectKey: string | undefined): string {
  const severity = issue.severity.charAt(0).toUpperCase() + issue.severity.slice(1).toLowerCase();
  const line = issue.line === undefined ? "" : `:${issue.line}`;
  return `• ${ruleLink(issue, projectKey)} (${severity}) in \`${shownFile(issue.file)}${line}\``;
}

function ruleLink(issue: z.infer<typeof issueSchema>, projectKey: string | undefined): string {
  if (issue.key === undefined || projectKey === undefined) {
    return issue.rule;
  }
  const query = new URLSearchParams({ id: projectKey, open: issue.key });
  return `<${SONAR_URL}/project/issues?${query}|${issue.rule}>`;
}

function shownFile(file: string): string {
  const safe = file.replace(/[`\s\p{C}]+/gu, " ").trim();
  const short = safe.length > MAX_FILE_CHARS ? `…${safe.slice(1 - MAX_FILE_CHARS)}` : safe;
  return short.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
