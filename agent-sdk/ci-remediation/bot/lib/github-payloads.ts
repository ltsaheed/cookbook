import type {
  Actor,
  FileStatus,
  PullCommit,
  PullFile,
  PullRequest,
  WorkflowJob,
  WorkflowRun,
} from "./github.js";

type Raw = Record<string, unknown>;

export function asRecord(value: unknown): Raw {
  return typeof value === "object" && value !== null ? (value as Raw) : {};
}

export function asArray(value: unknown): Raw[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

export function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" ? value : fallback;
}

export function mapPull(raw: Raw): PullRequest {
  const head = asRecord(raw.head);
  const base = asRecord(raw.base);
  return {
    number: asNumber(raw.number),
    state: raw.state === "open" ? "open" : "closed",
    merged: raw.merged === true || typeof raw.merged_at === "string",
    draft: raw.draft === true,
    title: asString(raw.title),
    body: asNullableString(raw.body),
    headRef: asString(head.ref),
    headSha: asString(head.sha),
    headRepoFullName: asNullableString(asRecord(head.repo).full_name),
    baseRef: asString(base.ref),
    baseSha: asString(base.sha),
    author: asActor(raw.user),
  };
}

export function mapFile(raw: Raw): PullFile {
  const patch = typeof raw.patch === "string" ? raw.patch : undefined;
  const previousPath = typeof raw.previous_filename === "string" ? raw.previous_filename : undefined;
  return {
    path: asString(raw.filename),
    status: asFileStatus(raw.status),
    ...(previousPath === undefined ? {} : { previousPath }),
    additions: asNumber(raw.additions),
    deletions: asNumber(raw.deletions),
    ...(patch === undefined ? {} : { patch }),
  };
}

export function mapPullCommit(raw: Raw): PullCommit {
  return {
    sha: asString(raw.sha),
    author: asActor(raw.author),
    email: asNullableString(asRecord(asRecord(raw.commit).author).email),
    isMerge: asArray(raw.parents).length > 1,
  };
}

export function mapRun(raw: Raw): WorkflowRun {
  return {
    id: asNumber(raw.id),
    workflowId: asNumber(raw.workflow_id),
    name: asString(raw.name, "CI"),
    event: asString(raw.event),
    status: asString(raw.status),
    conclusion: asNullableString(raw.conclusion),
    headBranch: asNullableString(raw.head_branch),
    headSha: asString(raw.head_sha),
    headRepoFullName: asNullableString(asRecord(raw.head_repository).full_name),
    actor: asActor(raw.actor),
    triggeringActor: asActor(raw.triggering_actor ?? raw.actor),
  };
}

export function mapJob(raw: Raw): WorkflowJob {
  return {
    id: asNumber(raw.id),
    name: asString(raw.name),
    status: asString(raw.status),
    conclusion: asNullableString(raw.conclusion),
    steps: asArray(raw.steps).map((step) => ({
      name: asString(step.name),
      conclusion: asNullableString(step.conclusion),
    })),
  };
}

function asActor(value: unknown): Actor | null {
  const raw = asRecord(value);
  const login = asString(raw.login);
  return login === "" ? null : { login, type: asString(raw.type, "User") };
}

function asFileStatus(value: unknown): FileStatus {
  switch (value) {
    case "added":
    case "modified":
    case "removed":
    case "renamed":
      return value;
    default:
      return "other";
  }
}
