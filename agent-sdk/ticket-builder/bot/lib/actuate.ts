import type { HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";
import { boundIssueKey } from "./parse-event.js";
import type { ActuateResult, LabelChange, RemoteLinkResult, TrackerConfig } from "./types.js";

export interface TurnTelemetry {
  setTraceAttributes(attributes: Record<string, string | number | boolean>): void;
  setMetricAttributes(attributes: Record<string, string | number | boolean>): void;
  setLogAttributes(attributes: Record<string, string | number | boolean>): void;
}

const READ_ISSUE_TOOL = "getJiraIssue";
const COMMENT_TOOL = "addCommentToJiraIssue";
const EDIT_TOOL = "editJiraIssue";
const REMOTE_LINK_TOOL = "addTeamworkGraphContext";
const REMOTE_LINK_TYPE = "jira-work-item-links-jira-work-item-remote-link";

export interface ActuateInput {
  change: LabelChange;
  issueKey: string;
  cloudId: string;
  comment?: string;
  pullRequestUrl?: string;
  continuationKey?: string | null;
  prefix: string;
  mcp: HostMcpRegistry;
  tracker: TrackerConfig;
  purpose?: "live" | "eval";
  telemetry?: TurnTelemetry;
}

export function nextLabels(
  current: readonly string[],
  change: LabelChange,
  prefix: string,
): string[] {
  const trigger = prefix;
  const inProgress = `${prefix}-in-progress`;
  const done = `${prefix}-done`;
  const remove = new Set<string>();
  const add: string[] = [];
  switch (change.action) {
    case "claim":
      remove.add(trigger);
      add.push(inProgress);
      break;
    case "record":
      remove.add(trigger);
      remove.add(inProgress);
      add.push(done);
      break;
    case "abort":
      switch (change.abort) {
        case "drop":
          remove.add(trigger);
          break;
        case "restore":
          remove.add(inProgress);
          add.push(trigger);
          break;
        default: {
          const exhaustiveAbort: never = change.abort;
          return exhaustiveAbort;
        }
      }
      break;
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
  const next = current.filter((label) => !remove.has(label));
  for (const label of add) {
    if (!next.includes(label)) {
      next.push(label);
    }
  }
  return next;
}

export async function actuate(input: ActuateInput): Promise<ActuateResult> {
  const issueKey = boundIssueKey(input.continuationKey, input.issueKey);
  const action =
    input.change.action === "abort" ? `abort:${input.change.abort}` : input.change.action;
  input.telemetry?.setTraceAttributes({ "ticket.key": issueKey, "ticket.action": action });
  input.telemetry?.setMetricAttributes({ "ticket.action": action });
  input.telemetry?.setLogAttributes({ "ticket.key": issueKey, "ticket.action": action });

  if (input.purpose === "eval") {
    return { status: "skipped", reason: "eval" };
  }
  if (input.tracker.kind === "none") {
    return { status: "not_connected" };
  }
  const comment = input.comment?.trim() ?? "";
  const marker = commentMarker(input.change, issueKey);
  const postedComment = marker === undefined || comment === "" ? comment : `${comment}\n${marker}`;
  if (input.change.action === "record" && comment === "") {
    return { status: "failed", message: "record needs a comment" };
  }
  const names = input.mcp.names();
  if (!names.includes(input.tracker.writeConnection)) {
    return { status: "not_connected" };
  }
  if (!names.includes(input.tracker.readConnection)) {
    return { status: "failed", message: "the Jira connection is not available" };
  }

  const issue = await callTool({
    mcp: input.mcp,
    connectionName: input.tracker.readConnection,
    tool: READ_ISSUE_TOOL,
    args: {
      cloudId: input.cloudId,
      issueIdOrKey: issueKey,
      fields: ["labels", "comment"],
      responseContentFormat: "markdown",
    },
  });
  if (!issue.ok) {
    return { status: "failed", message: issue.message };
  }
  const parsed = parseIssue(issue.result);
  if (parsed === undefined) {
    return { status: "failed", message: "could not read the issue labels" };
  }

  let commented = false;
  if (postedComment !== "" && !alreadyCommented(parsed.comments, postedComment, marker)) {
    const posted = await callTool({
      mcp: input.mcp,
      connectionName: input.tracker.writeConnection,
      tool: COMMENT_TOOL,
      args: {
        cloudId: input.cloudId,
        issueIdOrKey: issueKey,
        commentBody: postedComment,
        contentFormat: "markdown",
      },
    });
    if (!posted.ok) {
      return { status: "failed", message: posted.message };
    }
    commented = true;
  }

  const labels = nextLabels(parsed.labels, input.change, input.prefix);
  const edited = await callTool({
    mcp: input.mcp,
    connectionName: input.tracker.writeConnection,
    tool: EDIT_TOOL,
    args: {
      cloudId: input.cloudId,
      issueIdOrKey: issueKey,
      fields: { labels },
    },
  });
  if (!edited.ok) {
    const message = commented
      ? `The comment was posted but the labels did not change: ${edited.message}. Call this tool again to move the labels; it will not post the comment twice.`
      : edited.message;
    return { status: "failed", message };
  }

  const remoteLink = await linkPullRequest(input, issueKey);
  return { status: "acted", labels, commented, remoteLink };
}

async function linkPullRequest(input: ActuateInput, issueKey: string): Promise<RemoteLinkResult> {
  const url = input.pullRequestUrl?.trim() ?? "";
  if (input.change.action !== "record" || url === "" || input.tracker.kind === "none") {
    return "skipped";
  }
  const linked = await callTool({
    mcp: input.mcp,
    connectionName: input.tracker.writeConnection,
    tool: REMOTE_LINK_TOOL,
    args: {
      cloudId: input.cloudId,
      relationshipType: REMOTE_LINK_TYPE,
      objectIdentifier: issueKey,
      targetObjectIdentifier: url,
      title: "Pull request",
    },
  });
  return linked.ok ? "linked" : "failed";
}

async function callTool(input: {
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

function parseIssue(
  result: HostMcpCallResult,
): { labels: string[]; comments: string[] } | undefined {
  const issue = issueRecord(result.structuredContent) ?? issueRecord(tryParse(resultText(result)));
  if (issue === undefined) {
    return undefined;
  }
  const fields = asRecord(issue.fields) ? issue.fields : undefined;
  const labels = stringList(fields?.labels ?? issue.labels);
  if (labels === undefined) {
    return undefined;
  }
  const comments: string[] = [];
  collectCommentBodies(fields?.comment ?? issue.comment, comments);
  return { labels, comments };
}

function issueRecord(value: unknown): Record<string, unknown> | undefined {
  const direct = labeledIssue(value);
  if (direct !== undefined) {
    return direct;
  }
  if (!asRecord(value)) {
    return undefined;
  }
  return labeledIssue(value.issue);
}

function labeledIssue(value: unknown): Record<string, unknown> | undefined {
  if (!asRecord(value)) {
    return undefined;
  }
  const fields = asRecord(value.fields) ? value.fields : undefined;
  if (stringList(fields?.labels ?? value.labels) === undefined) {
    return undefined;
  }
  return value;
}

function commentMarker(change: LabelChange, issueKey: string): string | undefined {
  switch (change.action) {
    case "claim":
      return undefined;
    case "record":
      return `ticket-builder:record:${issueKey}`;
    case "abort":
      return `ticket-builder:${change.abort}:${issueKey}`;
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

function alreadyCommented(
  comments: readonly string[],
  comment: string,
  marker: string | undefined,
): boolean {
  if (marker !== undefined) {
    return comments.some((body) => body.includes(marker));
  }
  return comments.includes(comment);
}

function collectCommentBodies(value: unknown, found: string[]): void {
  if (typeof value === "string") {
    pushCommentBody(found, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectCommentBodies(entry, found);
    }
    return;
  }
  if (!asRecord(value)) {
    return;
  }
  if (value.body !== undefined) {
    pushCommentBody(found, commentBody(value.body));
    collectCommentBodies(value.comments, found);
    return;
  }
  if (value.comments !== undefined || value.comment !== undefined) {
    collectCommentBodies(value.comments, found);
    collectCommentBodies(value.comment, found);
    return;
  }
  pushCommentBody(found, richText(value));
}

function pushCommentBody(found: string[], body: string): void {
  const trimmed = body.trim();
  if (trimmed !== "") {
    found.push(trimmed);
  }
}

function commentBody(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return richText(value);
}

function richText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => richText(entry))
      .filter((entry) => entry !== "")
      .join("\n");
  }
  if (!asRecord(value)) {
    return "";
  }
  if (typeof value.text === "string") {
    return value.text;
  }
  return richText(value.content);
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return undefined;
  }
  return value;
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
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
