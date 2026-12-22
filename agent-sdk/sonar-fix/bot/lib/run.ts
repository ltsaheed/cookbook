import type { GitHubHandle } from "@grok/agent-sdk/channels/github";
import type { TelemetryApi, TelemetryAttributes } from "@grok/agent-sdk/telemetry";
import {
  ALWAYS_DRAFT,
  CHANGED_FILES_ONLY,
  LINK_WORK_ITEMS,
  MATCH_PRIOR_PRS,
  MERGED_PR_COMMENT,
  REQUEST_AUTHOR_REVIEW,
  SEVERITY_FLOOR,
  SEVERITY_FLOORS,
  SIZE_CAP,
  SKIP_STALE_DEFAULT_BRANCH,
  sizeLimit,
  watchedBranches,
} from "./config.js";

const PR_EVENTS = new Set(["pull_request", "pull_request_target", "merge_group"]);
const SKIP_RESULTS = new Set(["cancelled", "skipped"]);
const AUTOMATION_PREFIXES = ["cursor-sonar/", "cursor/ci-fix/", "cursor/build/"] as const;

export type TelemetrySink = Pick<
  TelemetryApi,
  "setTraceAttributes" | "setMetricAttributes" | "setLogAttributes"
>;

export interface FixRun {
  repo: string;
  headRepo: string | undefined;
  defaultBranch: string | undefined;
  buildId: number;
  buildNumber: number | undefined;
  /** GitHub keeps the build ID when someone re-runs a build, and raises this number. */
  attempt: number;
  conclusion: string;
  sha: string;
  shortSha: string;
  branch: string;
  pipeline: string;
  url: string | undefined;
}

export function recordRunTelemetry(
  telemetry: TelemetrySink | undefined,
  run: Pick<FixRun, "repo" | "branch" | "defaultBranch" | "buildId" | "conclusion">,
): void {
  if (telemetry === undefined) {
    return;
  }

  const targetBranch = run.defaultBranch ?? run.branch;
  const detailAttrs: TelemetryAttributes = {
    "sonar.repo": run.repo,
    "sonar.branch": targetBranch,
    "sonar.build_id": String(run.buildId),
    "sonar.conclusion": run.conclusion,
  };

  telemetry.setTraceAttributes(detailAttrs);
  telemetry.setMetricAttributes({ "sonar.conclusion": run.conclusion });
  telemetry.setLogAttributes(detailAttrs);
}

export function fixDecision(
  payload: unknown,
  watchesRepo: (fullName: string) => boolean,
): FixRun | undefined {
  const body = record(payload);
  const run = record(body?.workflow_run);
  const repository = record(body?.repository);
  if (body?.action !== "completed" || run === undefined || repository === undefined) {
    return undefined;
  }

  const repo = stringField(repository.full_name);
  const headRepo = stringField(record(run.head_repository)?.full_name);
  const defaultBranch = stringField(repository.default_branch);
  const sha = stringField(run.head_sha);
  const rawBranch = stringField(run.head_branch);
  const conclusion = stringField(run.conclusion);
  const buildId = numberField(run.id);

  if (
    repo === undefined ||
    sha === undefined ||
    rawBranch === undefined ||
    conclusion === undefined ||
    buildId === undefined ||
    !watchesRepo(repo) ||
    SKIP_RESULTS.has(conclusion)
  ) {
    return undefined;
  }

  const event = stringField(run.event);
  if (event !== undefined && PR_EVENTS.has(event)) {
    return undefined;
  }

  const branch = sourceBranch(rawBranch);
  if (
    branch === "" ||
    rawBranch.startsWith("refs/tags/") ||
    rawBranch.startsWith("gh-readonly-queue/") ||
    branch.startsWith("gh-readonly-queue/") ||
    AUTOMATION_PREFIXES.some((prefix) => branch.startsWith(prefix))
  ) {
    return undefined;
  }

  const name = stringField(run.name);
  const workflowId = numberField(run.workflow_id);
  const pipeline =
    name !== undefined && workflowId !== undefined
      ? `${name} (${workflowId})`
      : (name ?? (workflowId !== undefined ? String(workflowId) : ""));
  if (pipeline === "") {
    return undefined;
  }

  return {
    repo,
    headRepo,
    defaultBranch,
    buildId,
    buildNumber: numberField(run.run_number),
    attempt: numberField(run.run_attempt) ?? 1,
    conclusion,
    sha,
    shortSha: sha.slice(0, 8),
    branch,
    pipeline,
    url: stringField(run.html_url),
  };
}

export function fixPrompt(run: FixRun): string {
  const lines = [
    "GitHub Actions workflow run completed.",
    "",
    `BUILD_ID: ${run.buildId}`,
    `BUILD_RESULT: ${run.conclusion}`,
    `ANALYZED_SHA: ${run.sha}`,
    `SHORT_SHA: ${run.shortSha}`,
    // head_branch can still name the triggering pull request after that commit
    // is on the default branch. The merge target is the default branch.
    `SOURCE_BRANCH: ${run.defaultBranch ?? run.branch}`,
    `PIPELINE: ${run.pipeline}`,
    `REPO: ${run.repo}`,
  ];
  if (run.buildNumber !== undefined) {
    lines.push(`BUILD_NUMBER: ${run.buildNumber}`);
  }
  if (run.url !== undefined) {
    lines.push(`BUILD_URL: ${run.url}`);
  }

  const floor = SEVERITY_FLOORS[SEVERITY_FLOOR];
  const cap = sizeLimit();
  const branches = watchedBranches();
  lines.push(
    "",
    `SEVERITY_FLOOR: ${SEVERITY_FLOOR}`,
    `SEVERITY_LEGACY: ${floor.legacy.join(", ")}`,
    `SEVERITY_IMPACTS: ${floor.impacts.join(", ")}`,
    `WATCHED_BRANCHES: ${branches.length === 0 ? "all" : branches.join(", ")}`,
    `SIZE_CAP: ${SIZE_CAP}`,
    `SIZE_CAP_FILES: ${cap.files}`,
    `SIZE_CAP_LINES: ${cap.lines}`,
    `SKIP_STALE_DEFAULT_BRANCH: ${SKIP_STALE_DEFAULT_BRANCH}`,
    `CHANGED_FILES_ONLY: ${CHANGED_FILES_ONLY}`,
    `MATCH_PRIOR_PRS: ${MATCH_PRIOR_PRS}`,
    `ALWAYS_DRAFT: ${ALWAYS_DRAFT}`,
    `LINK_WORK_ITEMS: ${LINK_WORK_ITEMS}`,
    `REQUEST_AUTHOR_REVIEW: ${REQUEST_AUTHOR_REVIEW}`,
    `MERGED_PR_COMMENT: ${MERGED_PR_COMMENT}`,
    "",
    "This run is the approval to branch, commit, push the fix branch, and open one pull request.",
  );

  return lines.join("\n");
}

// A workflow_run or pull_request_target completion can name the triggering pull
// request's head even when the workflow checked out the default branch. Write
// approval requires that head repository to be the base repository and that
// commit to already be on the default branch. Compare reports "identical" or
// "behind" when the commit is the tip or an ancestor of it.
export async function approvesWrite(
  github: Pick<GitHubHandle, "request">,
  run: Pick<FixRun, "repo" | "headRepo" | "defaultBranch" | "sha">,
): Promise<boolean> {
  if (run.headRepo !== run.repo || run.defaultBranch === undefined) {
    return false;
  }

  const spec = `${run.defaultBranch}...${run.sha}`;
  let body: unknown;
  try {
    const response = await github.request({
      method: "GET",
      path: `/repos/${run.repo}/compare/${encodeURIComponent(spec)}`,
    });
    body = response.body;
  } catch (error) {
    if (isMissingRef(error)) {
      return false;
    }
    throw error;
  }

  const status = stringField(record(body)?.status);
  return status === "identical" || status === "behind";
}

// A workflow_run payload names a tag build by the bare tag in head_branch, so only the
// repository's refs can tell a tag from a branch. A branch and a tag may share a name,
// so a name that also resolves as a branch counts as a branch build.
export async function namesTag(
  github: Pick<GitHubHandle, "request">,
  run: Pick<FixRun, "repo" | "branch">,
): Promise<boolean> {
  const ref = run.branch.split("/").map(encodeURIComponent).join("/");
  return (
    (await refExists(github, `/repos/${run.repo}/git/ref/tags/${ref}`)) &&
    !(await refExists(github, `/repos/${run.repo}/git/ref/heads/${ref}`))
  );
}

async function refExists(github: Pick<GitHubHandle, "request">, path: string): Promise<boolean> {
  try {
    await github.request({ method: "GET", path });
    return true;
  } catch (error) {
    if (isMissingRef(error)) {
      return false;
    }
    throw error;
  }
}

function isMissingRef(error: unknown): boolean {
  return isRecord(error) && error.name === "GitHubApiError" && error.status === 404;
}

function sourceBranch(raw: string): string {
  return raw.replace(/^refs\/heads\//, "").replace(/^origin\//, "");
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}
