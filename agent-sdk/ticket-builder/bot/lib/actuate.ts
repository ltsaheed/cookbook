import type { HostMcpRegistry } from "@grok/agent-sdk";
import { callTool, type LabelsResult, readComments, readLabels } from "./linear.js";
import { boundIssueKey } from "./parse-event.js";
import type { ActuateResult, LabelChange, PullRequestLinkResult, TrackerConfig } from "./types.js";

export interface TurnTelemetry {
  setTraceAttributes(attributes: Record<string, string | number | boolean>): void;
  setMetricAttributes(attributes: Record<string, string | number | boolean>): void;
  setLogAttributes(attributes: Record<string, string | number | boolean>): void;
}

const SAVE_COMMENT_TOOL = "save_comment";
const SAVE_ISSUE_TOOL = "save_issue";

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
    const bodies = existing.comments.map((entry) => entry.body.trim());
    if (!alreadyCommented(bodies, postedComment, marker)) {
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
