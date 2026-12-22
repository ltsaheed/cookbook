export type BuildIssue = {
  issueKey: string;
  title: string;
  description: string;
  teamKey: string;
  labels: string[];
};

export type QueueParseResult = { ok: true; issue: BuildIssue } | { ok: false; error: string };

export type WebhookParseResult =
  | { ok: true; issue: BuildIssue }
  | { ok: false; reason: "ignored" | "stale" };

// Linear recommends one minute. Hosting can start the agent after it accepts
// the delivery, so allow for that. A replay inside the window cannot build
// twice, because claim_build checks the live labels.
const REPLAY_WINDOW_MS = 5 * 60_000;

const ISSUE_KEY: RegExp = /^[A-Z][A-Z0-9]{0,9}-\d+$/;

export function boundIssueKey(
  continuationKey: string | null | undefined,
  issueKey: string,
): string {
  if (typeof continuationKey === "string" && ISSUE_KEY.test(continuationKey.trim())) {
    return continuationKey.trim();
  }
  return issueKey;
}

export function parseQueueEvent(body: unknown): QueueParseResult {
  if (!isRecord(body)) {
    return { ok: false, error: "unsupported queue event" };
  }
  const issue = buildIssue(body);
  return issue === undefined
    ? { ok: false, error: "issueKey is required" }
    : { ok: true, issue };
}

export function parseLinearWebhook(
  body: unknown,
  options: { label: string; nowMs: number },
): WebhookParseResult {
  if (!isRecord(body)) {
    return { ok: false, reason: "ignored" };
  }

  const sentAt = body.webhookTimestamp;
  if (typeof sentAt !== "number" || !(Math.abs(options.nowMs - sentAt) <= REPLAY_WINDOW_MS)) {
    return { ok: false, reason: "stale" };
  }
  if (body.type !== "Issue" || !isRecord(body.data) || !labelWasAdded(body, options.label)) {
    return { ok: false, reason: "ignored" };
  }

  const issue = buildIssue(body.data);
  if (
    issue === undefined ||
    issue.labels.includes(`${options.label}-in-progress`) ||
    issue.labels.includes(`${options.label}-done`)
  ) {
    return { ok: false, reason: "ignored" };
  }

  return { ok: true, issue };
}

export function formatBuildPrompt(issue: BuildIssue): string {
  return [
    "Build this issue.",
    "",
    `issueKey: ${issue.issueKey}`,
    `title: ${issue.title}`,
    `description: ${issue.description}`,
    `teamKey: ${issue.teamKey}`,
    `labels: ${issue.labels.join(", ")}`,
  ].join("\n");
}

export function labelNames(value: unknown): string[] | undefined {
  const entries = isRecord(value) ? value.nodes : value;
  if (!Array.isArray(entries)) {
    return undefined;
  }

  const names: string[] = [];
  for (const entry of entries) {
    const name: unknown = isRecord(entry) ? entry.name : entry;
    if (typeof name !== "string") {
      return undefined;
    }
    names.push(name);
  }

  return names;
}

function labelWasAdded(body: Record<string, unknown>, label: string): boolean {
  const data = isRecord(body.data) ? body.data : {};
  const labels = Array.isArray(data.labels) ? data.labels.filter(isRecord) : [];
  const trigger = labels.find((entry) => entry.name === label);
  if (trigger === undefined) {
    return false;
  }

  if (body.action === "create") {
    return true;
  }
  const previous = isRecord(body.updatedFrom) ? body.updatedFrom.labelIds : undefined;
  if (body.action !== "update" || !Array.isArray(previous) || previous.includes(trigger.id)) {
    return false;
  }

  // abort_build restore adds the trigger label and removes in-progress in one
  // edit. Starting a run from that edit would loop on the same blocker.
  const current = new Set(labels.map((entry) => entry.id));
  return previous.every((id) => current.has(id));
}

function buildIssue(source: Record<string, unknown>): BuildIssue | undefined {
  const issueKey = [source.issueKey, source.identifier]
    .map((value) => stringValue(value).trim())
    .find((value) => ISSUE_KEY.test(value));
  if (issueKey === undefined) {
    return undefined;
  }
  return {
    issueKey,
    title: stringValue(source.title),
    description: stringValue(source.description),
    teamKey: issueKey.slice(0, issueKey.lastIndexOf("-")),
    labels: labelNames(source.labels) ?? [],
  };
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
