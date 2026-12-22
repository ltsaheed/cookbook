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

export type OctokitLike = {
  request(route: string, parameters?: Record<string, unknown>): Promise<{ data: unknown }>;
};

type Raw = Record<string, unknown>;

function asRecord(value: unknown): Raw {
  return typeof value === "object" && value !== null ? (value as Raw) : {};
}

function asArray(value: unknown): Raw[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" ? value : fallback;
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

function mapPull(raw: Raw): PullRequest {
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

function mapFile(raw: Raw): PullFile {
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

function mapPullCommit(raw: Raw): PullCommit {
  return {
    sha: asString(raw.sha),
    author: asActor(raw.author),
    email: asNullableString(asRecord(asRecord(raw.commit).author).email),
    isMerge: asArray(raw.parents).length > 1,
  };
}

function mapRun(raw: Raw): WorkflowRun {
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

function mapJob(raw: Raw): WorkflowJob {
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

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

const MAX_PAGES = 10;

export function octokitGitHubApi(octokit: OctokitLike, repo: RepoRef): GitHubApi {
  const base = { owner: repo.owner, repo: repo.name };

  return {
    repo,

    async getDefaultBranch() {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}", base);
      return asString(asRecord(data).default_branch, "main");
    },

    async getViewerLogin() {
      try {
        const { data } = await octokit.request("GET /user");
        return asNullableString(asRecord(data).login);
      } catch {
        return null;
      }
    },

    async getWorkflowRun(runId) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs/{run_id}", {
        ...base,
        run_id: runId,
      });
      return mapRun(asRecord(data));
    },

    async listWorkflowRunsForSha(sha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs", {
        ...base,
        head_sha: sha,
        per_page: 100,
      });
      return asArray(asRecord(data).workflow_runs).map(mapRun);
    },

    async listRunJobs(runId) {
      const jobs: WorkflowJob[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs",
          { ...base, run_id: runId, per_page: 100, page },
        );
        const batch = asArray(asRecord(data).jobs).map(mapJob);
        jobs.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return jobs;
    },

    async getJobLog(jobId) {
      try {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs",
          { ...base, job_id: jobId },
        );
        if (typeof data === "string") {
          return data;
        }
        if (data instanceof ArrayBuffer) {
          return new TextDecoder("utf-8").decode(new Uint8Array(data));
        }
        return null;
      } catch (error) {
        const status = errorStatus(error);
        if (status === 404 || status === 410) {
          return null;
        }
        throw error;
      }
    },

    async listPullsByHead(headBranch) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls", {
        ...base,
        state: "open",
        head: `${repo.owner}:${headBranch}`,
        per_page: 20,
      });
      return asArray(data).map(mapPull);
    },

    async getPull(pullNumber) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
        ...base,
        pull_number: pullNumber,
      });
      return mapPull(asRecord(data));
    },

    async listPullFiles(pullNumber) {
      const files: PullFile[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}/files",
          { ...base, pull_number: pullNumber, per_page: 100, page },
        );
        const batch = asArray(data).map(mapFile);
        files.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return files;
    },

    async listPullCommits(pullNumber) {
      const commits: PullCommit[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}/commits",
          { ...base, pull_number: pullNumber, per_page: 100, page },
        );
        const batch = asArray(data).map(mapPullCommit);
        commits.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return commits;
    },

    async compareCommits(baseRef, headRef) {
      const { data } = await octokit.request(
        "GET /repos/{owner}/{repo}/compare/{basehead}",
        { ...base, basehead: `${baseRef}...${headRef}` },
      );
      const raw = asRecord(data);
      const mergeBase = asRecord(raw.merge_base_commit);
      return {
        mergeBaseSha: asString(mergeBase.sha),
        files: asArray(raw.files).map(mapFile),
      };
    },

    async listCheckRuns(sha) {
      const runs: CheckRun[] = [];
      let total = 0;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/commits/{ref}/check-runs",
          { ...base, ref: sha, per_page: 100, page },
        );
        const raw = asRecord(data);
        total = asNumber(raw.total_count, total);
        const batch = asArray(raw.check_runs).map((run) => ({
          id: asNumber(run.id),
          name: asString(run.name),
          status: asString(run.status),
          conclusion: asNullableString(run.conclusion),
        }));
        runs.push(...batch);
        if (batch.length < 100 || runs.length >= total) {
          break;
        }
      }
      return { runs, complete: runs.length >= total };
    },

    async getCombinedStatus(sha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/status", {
        ...base,
        ref: sha,
      });
      const raw = asRecord(data);
      if (asNumber(raw.total_count) === 0) {
        return "none";
      }
      switch (raw.state) {
        case "success":
          return "success";
        case "failure":
        case "error":
          return "failure";
        default:
          return "pending";
      }
    },

    async getBranchSha(branch) {
      try {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/ref/{ref}", {
          ...base,
          ref: `heads/${branch}`,
        });
        return asNullableString(asRecord(asRecord(data).object).sha);
      } catch (error) {
        if (errorStatus(error) === 404) {
          return null;
        }
        throw error;
      }
    },

    async getCommit(sha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
        ...base,
        commit_sha: sha,
      });
      const raw = asRecord(data);
      return { sha: asString(raw.sha, sha), treeSha: asString(asRecord(raw.tree).sha) };
    },

    async getTree(treeSha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
        ...base,
        tree_sha: treeSha,
      });
      const raw = asRecord(data);
      const entries: TreeEntry[] = asArray(raw.tree).map((entry) => ({
        path: asString(entry.path),
        mode: asString(entry.mode),
        type: entry.type === "tree" ? "tree" : entry.type === "commit" ? "commit" : "blob",
        sha: asString(entry.sha),
        ...(typeof entry.size === "number" ? { size: entry.size } : {}),
      }));
      return { entries, truncated: raw.truncated === true };
    },

    async getBlob(blobSha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
        ...base,
        file_sha: blobSha,
      });
      const raw = asRecord(data);
      const content = asString(raw.content);
      return raw.encoding === "base64"
        ? new Uint8Array(Buffer.from(content.replace(/\s+/g, ""), "base64"))
        : new TextEncoder().encode(content);
    },

    async createBlob(content) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/git/blobs", {
        ...base,
        content,
        encoding: "utf-8",
      });
      return asString(asRecord(data).sha);
    },

    async createTree(baseTreeSha, entries) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/git/trees", {
        ...base,
        base_tree: baseTreeSha,
        tree: entries.map((entry) => ({
          path: entry.path,
          mode: entry.mode,
          type: "blob",
          sha: entry.sha,
        })),
      });
      return asString(asRecord(data).sha);
    },

    async createCommit(input) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/git/commits", {
        ...base,
        message: input.message,
        tree: input.treeSha,
        parents: input.parents,
      });
      return asString(asRecord(data).sha);
    },

    async createBranch(branch, sha) {
      try {
        await octokit.request("POST /repos/{owner}/{repo}/git/refs", {
          ...base,
          ref: `refs/heads/${branch}`,
          sha,
        });
        return "created";
      } catch (error) {
        if (errorStatus(error) === 422) {
          return "exists";
        }
        throw error;
      }
    },

    async createPull(input) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/pulls", {
        ...base,
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
      });
      const raw = asRecord(data);
      return { number: asNumber(raw.number), url: asString(raw.html_url) };
    },

    async updatePull(pullNumber, input) {
      await octokit.request("PATCH /repos/{owner}/{repo}/pulls/{pull_number}", {
        ...base,
        pull_number: pullNumber,
        ...input,
      });
    },

    async mergePull(pullNumber, input) {
      try {
        const { data } = await octokit.request(
          "PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge",
          {
            ...base,
            pull_number: pullNumber,
            sha: input.sha,
            merge_method: input.method,
            commit_title: input.title,
          },
        );
        const raw = asRecord(data);
        return { merged: raw.merged === true, sha: asString(raw.sha) };
      } catch (error) {
        const status = errorStatus(error);
        if (status === 405 || status === 409) {
          return { merged: false, sha: "" };
        }
        throw error;
      }
    },

    async requestReviewers(pullNumber, reviewers) {
      if (reviewers.length === 0) {
        return;
      }
      try {
        await octokit.request(
          "POST /repos/{owner}/{repo}/pulls/{pull_number}/requested_reviewers",
          { ...base, pull_number: pullNumber, reviewers: [...reviewers] },
        );
      } catch (error) {
        if (errorStatus(error) !== 422) {
          throw error;
        }
      }
    },

    async createComment(issueNumber, body) {
      await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
        ...base,
        issue_number: issueNumber,
        body,
      });
    },
  };
}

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

// ---- Git Trees reader (does not follow symlinks or submodules) ------------

export type ResolvedEntry =
  | { kind: "missing" }
  | { kind: "file"; mode: "100644" | "100755"; sha: string; size: number }
  | { kind: "dir"; sha: string }
  | { kind: "symlink" }
  | { kind: "submodule" }
  | { kind: "blocked"; at: string; why: "symlink" | "submodule" | "file" };

export type TreeReadResult =
  | { ok: true; text: string; mode: "100644" | "100755"; sha: string }
  | { ok: false; reason: "missing" | "not-a-file" | "too-large" | "binary"; detail: string };

function entryKind(entry: TreeEntry): "file" | "dir" | "symlink" | "submodule" {
  if (entry.type === "tree") {
    return "dir";
  }
  if (entry.type === "commit" || entry.mode === "160000") {
    return "submodule";
  }
  return entry.mode === "120000" ? "symlink" : "file";
}

export class RepoTree {
  private rootTree: Promise<string> | undefined;
  private readonly trees = new Map<string, Promise<TreeEntry[]>>();

  constructor(
    private readonly api: GitHubApi,
    readonly commitSha: string,
  ) {}

  private root(): Promise<string> {
    this.rootTree ??= this.api.getCommit(this.commitSha).then((commit) => commit.treeSha);
    return this.rootTree;
  }

  private tree(sha: string): Promise<TreeEntry[]> {
    let cached = this.trees.get(sha);
    if (cached === undefined) {
      cached = this.api.getTree(sha).then((tree) => tree.entries);
      this.trees.set(sha, cached);
    }
    return cached;
  }

  async resolve(path: string): Promise<ResolvedEntry> {
    let treeSha = await this.root();
    if (path === "") {
      return { kind: "dir", sha: treeSha };
    }
    const segments = path.split("/");
    for (let index = 0; index < segments.length; index += 1) {
      const entries = await this.tree(treeSha);
      const entry = entries.find((candidate) => candidate.path === segments[index]);
      if (entry === undefined) {
        return { kind: "missing" };
      }
      const kind = entryKind(entry);
      if (index < segments.length - 1) {
        if (kind !== "dir") {
          return { kind: "blocked", at: segments.slice(0, index + 1).join("/"), why: kind };
        }
        treeSha = entry.sha;
        continue;
      }
      switch (kind) {
        case "dir":
          return { kind: "dir", sha: entry.sha };
        case "symlink":
          return { kind: "symlink" };
        case "submodule":
          return { kind: "submodule" };
        case "file":
          return {
            kind: "file",
            mode: entry.mode === "100755" ? "100755" : "100644",
            sha: entry.sha,
            size: entry.size ?? 0,
          };
        default: {
          const unreachable: never = kind;
          throw new Error(`unhandled entry kind: ${String(unreachable)}`);
        }
      }
    }
    return { kind: "missing" };
  }

  async readText(path: string, maxBytes: number): Promise<TreeReadResult> {
    const resolved = await this.resolve(path);
    if (resolved.kind === "missing") {
      return { ok: false, reason: "missing", detail: "no such file at this commit" };
    }
    if (resolved.kind !== "file") {
      const what = resolved.kind === "blocked" ? `${resolved.at} is a ${resolved.why}` : resolved.kind;
      return { ok: false, reason: "not-a-file", detail: `not a regular file (${what})` };
    }
    if (resolved.size > maxBytes) {
      return {
        ok: false,
        reason: "too-large",
        detail: `file is ${resolved.size} bytes, above the ${maxBytes} byte limit`,
      };
    }
    const bytes = await this.api.getBlob(resolved.sha);
    if (bytes.length > maxBytes) {
      return { ok: false, reason: "too-large", detail: "file is above the size limit" };
    }
    if (bytes.includes(0)) {
      return { ok: false, reason: "binary", detail: "file is binary" };
    }
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { ok: true, text, mode: resolved.mode, sha: resolved.sha };
    } catch {
      return { ok: false, reason: "binary", detail: "file is not valid UTF-8" };
    }
  }
}

export type FileWrite = {
  path: string;
  content: string | null;
  mode: "100644" | "100755";
};

export type PushResult =
  | { status: "created"; commitSha: string }
  | { status: "branch-exists" };

/**
 * Push one commit on a brand-new branch through the Git Data API.
 * Only regular files (`100644`/`100755`) and deletions are supported, and
 * existing branches are never moved or force-pushed.
 */
export async function pushCommit(
  api: GitHubApi,
  input: { parentSha: string; branch: string; message: string; writes: readonly FileWrite[] },
): Promise<PushResult> {
  if (input.writes.length === 0) {
    throw new Error("refusing to push an empty commit");
  }
  if ((await api.getBranchSha(input.branch)) !== null) {
    return { status: "branch-exists" };
  }
  const parent = await api.getCommit(input.parentSha);
  const treeWrites = [];
  for (const write of input.writes) {
    treeWrites.push({
      path: write.path,
      mode: write.mode,
      sha: write.content === null ? null : await api.createBlob(write.content),
    });
  }
  const treeSha = await api.createTree(parent.treeSha, treeWrites);
  const commitSha = await api.createCommit({
    message: input.message,
    treeSha,
    parents: [input.parentSha],
  });
  const created = await api.createBranch(input.branch, commitSha);
  return created === "exists" ? { status: "branch-exists" } : { status: "created", commitSha };
}
