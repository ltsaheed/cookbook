import type { HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";
import { boundIssueKey, labelNames } from "./parse-event.js";
import type { ActuateResult, LabelChange, PullRequestLinkResult, TrackerConfig } from "./types.js";

export interface TurnTelemetry {
  setTraceAttributes(attributes: Record<string, string | number | boolean>): void;
  setMetricAttributes(attributes: Record<string, string | number | boolean>): void;
  setLogAttributes(attributes: Record<string, string | number | boolean>): void;
}

const READ_ISSUE_TOOL = "get_issue";
const LIST_COMMENTS_TOOL = "list_comments";
const SAVE_COMMENT_TOOL = "save_comment";
const SAVE_ISSUE_TOOL = "save_issue";
const MAX_COMMENT_PAGES = 20;

export interface ActuateInput {
  change: LabelChange;
  issueKey: string;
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
  const postedComment = marker === undefined || comment === "" ? comment : `${comment}\n\n\`${marker}\``;
  if (input.change.action === "record" && comment === "") {
    return { status: "failed", message: "record needs a comment" };
  }

  const names = input.mcp.names();
  if (!names.includes(input.tracker.writeConnection)) {
    return { status: "not_connected" };
  }
  if (!names.includes(input.tracker.readConnection)) {
    return { status: "failed", message: "the Linear connection is not available" };
  }

  const current = await readLabels(input.mcp, input.tracker.readConnection, issueKey);
  if (!current.ok) {
    return { status: "failed", message: current.message };
  }
  if (input.change.action === "claim") {
    const blocked = claimBlocker(current.labels, input.prefix);
    if (blocked !== undefined) {
      return { status: "failed", message: blocked };
    }
  }

  let commented = false;
  if (postedComment !== "") {
    const existing = await readComments(input.mcp, input.tracker.readConnection, issueKey);
    if (!existing.ok) {
      return { status: "failed", message: existing.message };
    }
    if (!alreadyCommented(existing.comments, postedComment, marker)) {
      const posted = await callTool({
        mcp: input.mcp,
        connectionName: input.tracker.writeConnection,
        tool: SAVE_COMMENT_TOOL,
        args: { issueId: issueKey, body: postedComment },
      });
      if (!posted.ok) {
        return { status: "failed", message: posted.message };
      }
      commented = true;
    }
  }

  const moved = await moveLabels(input, input.tracker, issueKey, current.labels);
  if (!moved.ok) {
    const message = commented
      ? `The comment was posted but the labels did not change: ${moved.message}. Call this tool again to move the labels; it will not post the comment twice.`
      : moved.message;
    return { status: "failed", message };
  }

  const pullRequestLink = await linkPullRequest(input, issueKey);
  return { status: "acted", labels: moved.labels, commented, pullRequestLink };
}

function claimBlocker(labels: readonly string[], prefix: string): string | undefined {
  if (!labels.includes(prefix)) {
    return `the issue does not have the ${prefix} label`;
  }
  const taken = [`${prefix}-in-progress`, `${prefix}-done`].find((label) => labels.includes(label));
  return taken === undefined ? undefined : `the issue already has the ${taken} label`;
}

async function moveLabels(
  input: ActuateInput,
  tracker: Extract<TrackerConfig, { kind: "linear" }>,
  issueKey: string,
  current: readonly string[],
): Promise<LabelsResult> {
  const next = nextLabels(current, input.change, input.prefix);
  const addLabels = next.filter((label) => !current.includes(label));
  const removeLabels = current.filter((label) => !next.includes(label));
  if (addLabels.length === 0 && removeLabels.length === 0) {
    return { ok: true, labels: next };
  }

  const edited = await callTool({
    mcp: input.mcp,
    connectionName: tracker.writeConnection,
    tool: SAVE_ISSUE_TOOL,
    args: {
      id: issueKey,
      ...(addLabels.length > 0 ? { addLabels } : {}),
      ...(removeLabels.length > 0 ? { removeLabels } : {}),
    },
  });
  if (!edited.ok) {
    return edited;
  }

  const after = await readLabels(input.mcp, tracker.readConnection, issueKey);
  if (!after.ok) {
    return after;
  }

  const missing = addLabels.filter((label) => !after.labels.includes(label));
  if (missing.length > 0) {
    return {
      ok: false,
      message: `Linear did not add ${missing.join(", ")}. Check that the label exists for this team`,
    };
  }
  const left = removeLabels.filter((label) => after.labels.includes(label));
  if (left.length > 0) {
    return { ok: false, message: `Linear did not remove ${left.join(", ")}` };
  }

  return after;
}

async function linkPullRequest(
  input: ActuateInput,
  issueKey: string,
): Promise<PullRequestLinkResult> {
  const url = input.pullRequestUrl?.trim() ?? "";
  if (input.change.action !== "record" || url === "" || input.tracker.kind === "none") {
    return "skipped";
  }
  const linked = await callTool({
    mcp: input.mcp,
    connectionName: input.tracker.writeConnection,
    tool: SAVE_ISSUE_TOOL,
    args: { id: issueKey, links: [{ url, title: "Pull request" }] },
  });
  return linked.ok ? "linked" : "failed";
}

type LabelsResult = { ok: true; labels: string[] } | { ok: false; message: string };

async function readLabels(
  mcp: HostMcpRegistry,
  connectionName: string,
  issueKey: string,
): Promise<LabelsResult> {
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
  const issue = asRecord(payload) && asRecord(payload.issue) ? payload.issue : payload;
  const labels = asRecord(issue) ? labelNames(issue.labels) : undefined;
  return labels === undefined
    ? { ok: false, message: "could not read the issue labels" }
    : { ok: true, labels };
}

async function readComments(
  mcp: HostMcpRegistry,
  connectionName: string,
  issueKey: string,
): Promise<{ ok: true; comments: string[] } | { ok: false; message: string }> {
  const comments: string[] = [];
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
    const record = asRecord(payload) ? payload : {};
    const entries = Array.isArray(payload) ? payload : (record.comments ?? record.nodes);
    if (!Array.isArray(entries)) {
      return { ok: false, message: "could not read the issue comments" };
    }
    for (const entry of entries) {
      if (asRecord(entry) && typeof entry.body === "string") {
        comments.push(entry.body.trim());
      }
    }

    const pageInfo = asRecord(record.pageInfo) ? record.pageInfo : record;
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

function resultPayload(result: HostMcpCallResult): unknown {
  return result.structuredContent ?? tryParse(resultText(result));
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
