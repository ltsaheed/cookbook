export type BuildIssue = {
  issueKey: string;
  summary: string;
  description: string;
  projectKey: string;
  issueType: string;
  labels: string[];
};

export type ParseOptions = {
  label: string;
  requireLabel: boolean;
};

export type ParseResult =
  | { ok: true; issue: BuildIssue }
  | { ok: false; ignored: true }
  | { ok: false; error: string };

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

export function parseBuildEvent(body: unknown, options: ParseOptions): ParseResult {
  if (!isRecord(body)) {
    return { ok: false, error: "unsupported queue event" };
  }
  const issueKey = issueKeyOf(body);
  if (issueKey === "") {
    if (typeof body.webhookEvent === "string" || typeof body.type === "string") {
      return { ok: false, ignored: true };
    }
    return { ok: false, error: "issueKey is required" };
  }
  const labels = labelsOf(body.labels);
  if (options.requireLabel && !labels.includes(options.label)) {
    return { ok: false, ignored: true };
  }
  return {
    ok: true,
    issue: {
      issueKey,
      summary: stringValue(body.summary),
      description: richText(body.description),
      projectKey: stringValue(body.projectKey),
      issueType: stringValue(body.issueType),
      labels,
    },
  };
}

export function formatBuildPrompt(issue: BuildIssue): string {
  return [
    "Build this issue.",
    "",
    `issueKey: ${issue.issueKey}`,
    `summary: ${issue.summary}`,
    `description: ${issue.description}`,
    `projectKey: ${issue.projectKey}`,
    `issueType: ${issue.issueType}`,
    `labels: ${issue.labels.join(", ")}`,
  ].join("\n");
}

function issueKeyOf(body: Record<string, unknown>): string {
  for (const key of ["issueKey", "identifier", "key"]) {
    const value = body[key];
    if (typeof value === "string" && ISSUE_KEY.test(value.trim())) {
      return value.trim();
    }
  }
  return "";
}

function labelsOf(value: unknown): string[] {
  if (typeof value === "string") {
    return splitLabels(value);
  }
  if (!Array.isArray(value)) {
    return [];
  }
  const labels: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      labels.push(...splitLabels(entry));
    }
  }
  return labels;
}

function splitLabels(value: string): string[] {
  return value
    .split(",")
    .map((label) => label.trim())
    .filter((label) => label !== "");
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
  if (!isRecord(value)) {
    return "";
  }
  if (typeof value.text === "string") {
    return value.text;
  }
  return richText(value.content);
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
