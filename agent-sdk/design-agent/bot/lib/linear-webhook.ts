export type WebhookParseResult =
  | { ok: true; issueKey: string }
  | { ok: false; reason: "ignored" | "stale" };

// Linear recommends one minute. Hosting can start the agent after it accepts
// the delivery, so allow for that.
const REPLAY_WINDOW_MS = 5 * 60_000;

const ISSUE_KEY = /^[A-Z][A-Z0-9]{0,9}-\d+$/;

/** Only a delivery that has just added the label starts a run. */
export function parseLinearWebhook(
  body: unknown,
  options: { label: string; teams: readonly string[]; nowMs: number },
): WebhookParseResult {
  if (!isRecord(body)) {
    return { ok: false, reason: "ignored" };
  }

  const sentAt = body.webhookTimestamp;
  if (typeof sentAt !== "number" || !(Math.abs(options.nowMs - sentAt) <= REPLAY_WINDOW_MS)) {
    return { ok: false, reason: "stale" };
  }

  const issueKey = isRecord(body.data) ? body.data.identifier : undefined;
  if (body.type !== "Issue" || !isIssueKey(issueKey) || !labelWasAdded(body, options.label)) {
    return { ok: false, reason: "ignored" };
  }
  return options.teams.includes(issueKey.slice(0, issueKey.lastIndexOf("-")))
    ? { ok: true, issueKey }
    : { ok: false, reason: "ignored" };
}

export function formatDesignPrompt(issueKey: string): string {
  return `Design the UI for Linear issue ${issueKey}. Read the issue with read_ticket first.`;
}

export function isIssueKey(value: unknown): value is string {
  return typeof value === "string" && ISSUE_KEY.test(value);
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
  return body.action === "update" && Array.isArray(previous) && !previous.includes(trigger.id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
