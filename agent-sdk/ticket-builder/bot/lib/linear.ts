import type { HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";
import { labelNames } from "./parse-event.js";

export type LabelsResult = { ok: true; labels: string[] } | { ok: false; message: string };

export interface ILinearComment {
  id: string | undefined;
  body: string;
  /** Linear user ID. Undefined when Linear names no person, such as for an integration. */
  authorId: string | undefined;
  createdAt: string | undefined;
}

type CommentsResult = { ok: true; comments: ILinearComment[] } | { ok: false; message: string };

type IssueResult = { ok: true; issue: Record<string, unknown> } | { ok: false; message: string };

const READ_ISSUE_TOOL = "get_issue";
const LIST_COMMENTS_TOOL = "list_comments";
const MAX_COMMENT_PAGES = 20;

export async function readLabels(
  mcp: HostMcpRegistry,
  connectionName: string,
  issueKey: string,
): Promise<LabelsResult> {
  const read = await readIssue(mcp, connectionName, issueKey);
  if (!read.ok) {
    return read;
  }
  const labels = labelNames(read.issue.labels);
  return labels === undefined
    ? { ok: false, message: "could not read the issue labels" }
    : { ok: true, labels };
}

export async function readIssue(
  mcp: HostMcpRegistry,
  connectionName: string,
  issueKey: string,
): Promise<IssueResult> {
  const read = await callTool({
    mcp,
    connectionName,
    tool: READ_ISSUE_TOOL,
    args: { id: issueKey },
  });
  if (!read.ok) {
    return read;
  }

  const payload = resultPayload(read.result);
  const issue = isRecord(payload) && isRecord(payload.issue) ? payload.issue : payload;
  return { ok: true, issue: isRecord(issue) ? issue : {} };
}

export async function readComments(
  mcp: HostMcpRegistry,
  connectionName: string,
  issueKey: string,
): Promise<CommentsResult> {
  const comments: ILinearComment[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const read = await callTool({
      mcp,
      connectionName,
      tool: LIST_COMMENTS_TOOL,
      args: { issueId: issueKey, limit: 250, ...(cursor === undefined ? {} : { cursor }) },
    });
    if (!read.ok) {
      return read;
    }

    const payload = resultPayload(read.result);
    const record = isRecord(payload) ? payload : {};
    const entries = Array.isArray(payload) ? payload : (record.comments ?? record.nodes);
    if (!Array.isArray(entries)) {
      return { ok: false, message: "could not read the issue comments" };
    }
    for (const entry of entries) {
      if (isRecord(entry) && typeof entry.body === "string") {
        comments.push(toComment(entry, entry.body));
      }
    }

    const pageInfo = isRecord(record.pageInfo) ? record.pageInfo : record;
    const next = pageInfo.endCursor ?? pageInfo.nextCursor ?? pageInfo.cursor;
    if (pageInfo.hasNextPage === false || (pageInfo.hasNextPage !== true && next == null)) {
      return { ok: true, comments };
    }
    if (typeof next !== "string" || next === "" || next === cursor) {
      break;
    }
    cursor = next;
  }

  return { ok: false, message: "could not read all of the issue comments" };
}

export async function callTool(input: {
  mcp: HostMcpRegistry;
  connectionName: string;
  tool: string;
  args: Record<string, unknown>;
}): Promise<{ ok: true; result: HostMcpCallResult } | { ok: false; message: string }> {
  try {
    const result = await input.mcp.callTool(input.connectionName, input.tool, input.args);
    if (result.isError === true) {
      return { ok: false, message: resultText(result) || `${input.tool} failed` };
    }
    return { ok: true, result };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function toComment(entry: Record<string, unknown>, body: string): ILinearComment {
  const author = isRecord(entry.author) ? entry.author : entry.user;
  return {
    id: optionalString(entry.id),
    body,
    authorId: isRecord(author) ? optionalString(author.id) : undefined,
    createdAt: optionalString(entry.createdAt),
  };
}

function resultPayload(result: HostMcpCallResult): unknown {
  return result.structuredContent ?? tryParse(resultText(result));
}

function resultText(result: HostMcpCallResult): string {
  return result.content
    .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
    .filter((part) => part !== "")
    .join("\n")
    .trim();
}

function tryParse(text: string): unknown {
  if (text === "") {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
