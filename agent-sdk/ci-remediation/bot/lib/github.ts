import type { MergeMethod } from "./config.js";

export type RepoRef = { owner: string; name: string };

export function parseRepoFullName(fullName: string): RepoRef | undefined {
  const parts = fullName.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return undefined;
  }
  return { owner: parts[0], name: parts[1] };
}

export function repoFullName(repo: RepoRef): string {
  return `${repo.owner}/${repo.name}`;
}

export type FileStatus = "added" | "modified" | "removed" | "renamed" | "other";

export type Actor = { login: string; type: string };

export type PullRequest = {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  title: string;
  body: string | null;
  headRef: string;
  headSha: string;
  headRepoFullName: string | null;
  baseRef: string;
  baseSha: string;
  author: Actor | null;
};

export type PullFile = {
  path: string;
  status: FileStatus;
  previousPath?: string;
  additions: number;
  deletions: number;
  patch?: string;
};

export type PullCommit = {
  sha: string;
  author: Actor | null;
  email: string | null;
  isMerge: boolean;
};

export type WorkflowRun = {
  id: number;
  workflowId: number;
  name: string;
  event: string;
  status: string;
  conclusion: string | null;
  headBranch: string | null;
  headSha: string;
  headRepoFullName: string | null;
  actor: Actor | null;
  triggeringActor: Actor | null;
};

export type WorkflowJob = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps: { name: string; conclusion: string | null }[];
};

export type CheckRun = { id: number; name: string; status: string; conclusion: string | null };

export type TreeEntry = {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
};

export type CompareResult = {
  mergeBaseSha: string;
  files: PullFile[];
};

export type GitHubApi = {
  readonly repo: RepoRef;
  getDefaultBranch(): Promise<string>;
  getViewerLogin(): Promise<string | null>;
  getWorkflowRun(runId: number): Promise<WorkflowRun>;
  listWorkflowRunsForSha(sha: string): Promise<WorkflowRun[]>;
  listRunJobs(runId: number): Promise<WorkflowJob[]>;
  getJobLog(jobId: number): Promise<string | null>;
  listPullsByHead(headBranch: string): Promise<PullRequest[]>;
  getPull(pullNumber: number): Promise<PullRequest>;
  listPullFiles(pullNumber: number): Promise<PullFile[]>;
  listPullCommits(pullNumber: number): Promise<PullCommit[]>;
  compareCommits(base: string, head: string): Promise<CompareResult>;
  listCheckRuns(sha: string): Promise<{ runs: CheckRun[]; complete: boolean }>;
  getCombinedStatus(sha: string): Promise<"success" | "pending" | "failure" | "none">;
  getBranchSha(branch: string): Promise<string | null>;
  getCommit(sha: string): Promise<{ sha: string; treeSha: string }>;
  getTree(treeSha: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  getBlob(blobSha: string): Promise<Uint8Array>;
  createBlob(content: string): Promise<string>;
  createTree(
    baseTreeSha: string,
    entries: { path: string; mode: "100644" | "100755"; sha: string | null }[],
  ): Promise<string>;
  createCommit(input: { message: string; treeSha: string; parents: string[] }): Promise<string>;
  createBranch(branch: string, sha: string): Promise<"created" | "exists">;
  createPull(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; url: string }>;
  updatePull(
    pullNumber: number,
    input: { state?: "closed"; base?: string; body?: string },
  ): Promise<void>;
  mergePull(
    pullNumber: number,
    input: { sha: string; method: MergeMethod; title: string },
  ): Promise<{ merged: boolean; sha: string }>;
  requestReviewers(pullNumber: number, reviewers: readonly string[]): Promise<void>;
  createComment(issueNumber: number, body: string): Promise<void>;
};

/** Emails on the commits that one person wrote in a pull request. */
export async function commitEmails(
  api: Pick<GitHubApi, "listPullCommits">,
  pullNumber: number,
  login: string,
): Promise<string[]> {
  const commits = await api.listPullCommits(pullNumber);
  return commits.flatMap((commit) =>
    commit.author?.login === login && commit.email !== null ? [commit.email] : [],
  );
}
