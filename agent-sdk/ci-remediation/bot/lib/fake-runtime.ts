import { createHash } from "node:crypto";
import type { CloudAgentStatus } from "@grok/agent-sdk/extensions/cursor-cloud-agents";
import { type AgentConfig, agentConfig, effectiveConfigFor } from "./config.js";
import { diffLines } from "./door-policy.js";
import { FakeFeedback } from "./fake-feedback.js";
import type { IGitHubSource } from "./feedback/collect.js";
import { parseGitHubFeedback } from "./feedback/github-events.js";
import type {
  CheckRun,
  FileStatus,
  GitHubApi,
  PullCommit,
  PullFile,
  PullRequest,
  RepoRef,
  TreeEntry,
  WorkflowJob,
  WorkflowRun,
} from "./github.js";
import { handleRunEvent, type Outcome } from "./remediation.js";
import type { CloudAgentClient, CloudAgentSnapshot, Deps } from "./runtime.js";
import { type CaseRecord, CaseStore, memoryKv } from "./state.js";

type CombinedStatus = "success" | "failure" | "pending" | "none";

export const EVAL_FIXTURE_FILE = "ci-fixer/eval-fixture.json";

export type FakeCloudBehavior = {
  files?: Record<string, string | null>;
  branch?: string;
  baseSha?: string;
  status?: CloudAgentStatus;
  result?: string;
  error?: string;
  watching?: boolean;
};

type FakeCommit = { sha: string; tree: Map<string, FakeEntry>; parents: string[]; message: string };
type FakeEntry =
  | { kind: "file"; content: Uint8Array; mode: "100644" | "100755" }
  | { kind: "symlink"; target: string }
  | { kind: "submodule"; commit: string };

type FakePullState = PullRequest & {
  files: PullFile[];
  requestedReviewers: string[];
  comments: string[];
  commits: PullCommit[];
  mergeMethod?: string;
  refuseMerge?: boolean;
};

function hashHex(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

export class FakeGitHub implements GitHubApi {
  readonly repo: RepoRef;
  defaultBranch = "main";
  viewerLogin: string | null = "ci-remediator[bot]";

  readonly commits = new Map<string, FakeCommit>();
  readonly branches = new Map<string, string>();
  readonly pulls = new Map<number, FakePullState>();
  readonly runs = new Map<number, WorkflowRun>();
  readonly jobs = new Map<number, WorkflowJob[]>();
  readonly logs = new Map<number, string>();
  readonly checkRuns = new Map<string, { runs: CheckRun[]; complete: boolean }>();
  readonly combinedStatuses = new Map<string, CombinedStatus>();

  private readonly blobs = new Map<string, Uint8Array>();
  private readonly trees = new Map<string, TreeEntry[]>();
  private nextPrNumber = 100;
  private nextCommitSeq = 1;

  constructor(repo: RepoRef = { owner: "acme", name: "app" }) {
    this.repo = repo;
  }

  seedCommit(input: {
    sha: string;
    files: Record<string, string | Uint8Array | FakeEntry>;
    parents?: string[];
    message?: string;
  }): string {
    const tree = new Map<string, FakeEntry>();
    for (const [path, value] of Object.entries(input.files)) {
      if (typeof value === "string") {
        tree.set(path, { kind: "file", content: encode(value), mode: "100644" });
      } else if (value instanceof Uint8Array) {
        tree.set(path, { kind: "file", content: value, mode: "100644" });
      } else {
        tree.set(path, value);
      }
    }
    this.commits.set(input.sha, {
      sha: input.sha,
      tree,
      parents: input.parents ?? [],
      message: input.message ?? "seed",
    });
    return input.sha;
  }

  commitOnBranch(
    branch: string,
    parentSha: string,
    changes: Record<string, string | null>,
    message = "cloud agent commit",
  ): string {
    const parent = this.commits.get(parentSha);
    if (parent === undefined) {
      throw new Error(`unknown parent commit ${parentSha}`);
    }
    const tree = new Map(parent.tree);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) {
        tree.delete(path);
      } else {
        tree.set(path, { kind: "file", content: encode(content), mode: "100644" });
      }
    }
    const sha = hashHex(`commit:${this.nextCommitSeq++}:${branch}:${parentSha}:${message}`);
    this.commits.set(sha, { sha, tree, parents: [parentSha], message });
    this.branches.set(branch, sha);
    return sha;
  }

  seedPull(
    pull: Omit<PullRequest, "merged" | "draft"> & {
      merged?: boolean;
      draft?: boolean;
      files?: PullFile[];
      refuseMerge?: boolean;
    },
  ): FakePullState {
    const state: FakePullState = {
      ...pull,
      merged: pull.merged ?? false,
      draft: pull.draft ?? false,
      files: pull.files ?? [],
      requestedReviewers: [],
      comments: [],
      commits: [],
      refuseMerge: pull.refuseMerge,
    };
    this.pulls.set(pull.number, state);
    if (pull.number >= this.nextPrNumber) {
      this.nextPrNumber = pull.number + 1;
    }
    this.branches.set(pull.headRef, pull.headSha);
    return state;
  }

  seedRun(run: WorkflowRun, jobs: WorkflowJob[] = [], jobLogs: Record<number, string> = {}): void {
    this.runs.set(run.id, run);
    this.jobs.set(run.id, jobs);
    for (const [id, text] of Object.entries(jobLogs)) {
      this.logs.set(Number(id), text);
    }
  }

  seedChecks(
    sha: string,
    runs: CheckRun[],
    options: { complete?: boolean; combinedStatus?: CombinedStatus } = {},
  ): void {
    this.checkRuns.set(sha, { runs, complete: options.complete ?? true });
    this.combinedStatuses.set(sha, options.combinedStatus ?? "none");
  }

  commentsOn(prNumber: number): string[] {
    return [...(this.pulls.get(prNumber)?.comments ?? [])];
  }

  openFixPrs(): FakePullState[] {
    return [...this.pulls.values()].filter(
      (pr) => pr.headRef.startsWith("ci-fix/") && pr.state === "open",
    );
  }

  allFixPrs(): FakePullState[] {
    return [...this.pulls.values()].filter((pr) => pr.headRef.startsWith("ci-fix/"));
  }

  private buildTreeHierarchy(files: Map<string, FakeEntry>): string {
    const byDir = new Map<string, TreeEntry[]>();
    const ensureDir = (dir: string): TreeEntry[] => {
      let list = byDir.get(dir);
      if (list === undefined) {
        list = [];
        byDir.set(dir, list);
      }
      return list;
    };
    ensureDir("");

    const childDirs = new Map<string, Set<string>>();
    for (const [path, entry] of files.entries()) {
      const parts = path.split("/");
      for (let i = 0; i < parts.length - 1; i += 1) {
        const parentDir = parts.slice(0, i).join("/");
        const childDir = parts.slice(0, i + 1).join("/");
        let set = childDirs.get(parentDir);
        if (set === undefined) {
          set = new Set();
          childDirs.set(parentDir, set);
        }
        set.add(childDir);
        ensureDir(childDir);
      }
      const dir = parts.slice(0, -1).join("/");
      const name = parts[parts.length - 1] ?? path;
      if (entry.kind === "file") {
        const sha = hashHex(`blob:${path}:${decode(entry.content)}`);
        this.blobs.set(sha, entry.content);
        ensureDir(dir).push({
          path: name,
          mode: entry.mode,
          type: "blob",
          sha,
          size: entry.content.length,
        });
      } else if (entry.kind === "symlink") {
        const bytes = encode(entry.target);
        const sha = hashHex(`sym:${path}:${entry.target}`);
        this.blobs.set(sha, bytes);
        ensureDir(dir).push({ path: name, mode: "120000", type: "blob", sha, size: bytes.length });
      } else {
        ensureDir(dir).push({ path: name, mode: "160000", type: "commit", sha: entry.commit });
      }
    }

    const depth = (dir: string): number => (dir === "" ? 0 : dir.split("/").length);
    const dirs = [...byDir.keys()].sort((a, b) => depth(b) - depth(a));
    const dirShas = new Map<string, string>();
    for (const dir of dirs) {
      const entries = [...(byDir.get(dir) ?? [])];
      for (const child of childDirs.get(dir) ?? []) {
        const childName = child.split("/").pop() ?? child;
        entries.push({ path: childName, mode: "040000", type: "tree", sha: dirShas.get(child) ?? "" });
      }
      entries.sort((a, b) => a.path.localeCompare(b.path));
      const sha = hashHex(`tree:${dir}:${JSON.stringify(entries)}`);
      this.trees.set(sha, entries);
      dirShas.set(dir, sha);
    }
    return dirShas.get("") ?? "";
  }

  private ancestorsOf(sha: string): Set<string> {
    const seen = new Set<string>();
    const stack = [sha];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || seen.has(current)) {
        continue;
      }
      seen.add(current);
      const commit = this.commits.get(current);
      if (commit !== undefined) {
        stack.push(...commit.parents);
      }
    }
    return seen;
  }

  private mergeBase(a: string, b: string): string {
    const ancA = this.ancestorsOf(a);
    const queue = [b];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined || visited.has(cur)) {
        continue;
      }
      if (ancA.has(cur)) {
        return cur;
      }
      visited.add(cur);
      const commit = this.commits.get(cur);
      if (commit !== undefined) {
        queue.push(...commit.parents);
      }
    }
    return "";
  }

  async getDefaultBranch(): Promise<string> {
    return this.defaultBranch;
  }

  async getViewerLogin(): Promise<string | null> {
    return this.viewerLogin;
  }

  async getWorkflowRun(runId: number): Promise<WorkflowRun> {
    const run = this.runs.get(runId);
    if (run === undefined) {
      throw new Error(`run ${runId} not found`);
    }
    return run;
  }

  async listWorkflowRunsForSha(sha: string): Promise<WorkflowRun[]> {
    return [...this.runs.values()].filter((run) => run.headSha === sha);
  }

  async listRunJobs(runId: number): Promise<WorkflowJob[]> {
    return this.jobs.get(runId) ?? [];
  }

  async getJobLog(jobId: number): Promise<string | null> {
    return this.logs.get(jobId) ?? null;
  }

  async listPullsByHead(headBranch: string): Promise<PullRequest[]> {
    return [...this.pulls.values()].filter(
      (pr) => pr.state === "open" && pr.headRef === headBranch,
    );
  }

  async getPull(pullNumber: number): Promise<PullRequest> {
    const pr = this.pulls.get(pullNumber);
    if (pr === undefined) {
      throw new Error(`pull #${pullNumber} not found`);
    }
    return pr;
  }

  async listPullFiles(pullNumber: number): Promise<PullFile[]> {
    return this.pulls.get(pullNumber)?.files ?? [];
  }

  async listPullCommits(pullNumber: number): Promise<PullCommit[]> {
    return this.pulls.get(pullNumber)?.commits ?? [];
  }

  async compareCommits(baseRef: string, headRef: string) {
    const baseSha = this.branches.get(baseRef) ?? baseRef;
    const headSha = this.branches.get(headRef) ?? headRef;
    const baseCommit = this.commits.get(baseSha);
    const headCommit = this.commits.get(headSha);
    if (baseCommit === undefined || headCommit === undefined) {
      throw new Error(`compareCommits: unknown ref ${baseRef}...${headRef}`);
    }
    const allPaths = new Set([...baseCommit.tree.keys(), ...headCommit.tree.keys()]);
    const files: PullFile[] = [];
    for (const path of [...allPaths].sort()) {
      const before = baseCommit.tree.get(path);
      const after = headCommit.tree.get(path);
      if (before === undefined && after !== undefined) {
        const text = after.kind === "file" ? decode(after.content) : "";
        const diff = diffLines("", text);
        files.push({ path, status: "added", additions: diff.added.length, deletions: 0 });
      } else if (before !== undefined && after === undefined) {
        const text = before.kind === "file" ? decode(before.content) : "";
        const diff = diffLines(text, "");
        files.push({ path, status: "removed", additions: 0, deletions: diff.removed.length });
      } else if (before !== undefined && after !== undefined) {
        const bText = before.kind === "file" ? decode(before.content) : JSON.stringify(before);
        const aText = after.kind === "file" ? decode(after.content) : JSON.stringify(after);
        if (bText !== aText) {
          const diff = diffLines(bText, aText);
          const status: FileStatus = "modified";
          files.push({
            path,
            status,
            additions: diff.added.length,
            deletions: diff.removed.length,
          });
        }
      }
    }
    return { mergeBaseSha: this.mergeBase(baseSha, headSha), files };
  }

  async listCheckRuns(sha: string) {
    return this.checkRuns.get(sha) ?? { runs: [], complete: true };
  }

  async getCombinedStatus(sha: string): Promise<CombinedStatus> {
    return this.combinedStatuses.get(sha) ?? "none";
  }

  async getBranchSha(branch: string): Promise<string | null> {
    return this.branches.get(branch) ?? null;
  }

  async getCommit(sha: string) {
    const commit = this.commits.get(sha);
    if (commit === undefined) {
      throw new Error(`commit ${sha} not found`);
    }
    return { sha: commit.sha, treeSha: this.buildTreeHierarchy(commit.tree) };
  }

  async getTree(treeSha: string) {
    const entries = this.trees.get(treeSha);
    if (entries === undefined) {
      throw new Error(`tree ${treeSha} not found`);
    }
    return { entries, truncated: false };
  }

  async getBlob(blobSha: string): Promise<Uint8Array> {
    const bytes = this.blobs.get(blobSha);
    if (bytes === undefined) {
      throw new Error(`blob ${blobSha} not found`);
    }
    return bytes;
  }

  async createBlob(content: string): Promise<string> {
    const bytes = encode(content);
    const sha = hashHex(`blob:${content}`);
    this.blobs.set(sha, bytes);
    return sha;
  }

  async createTree(
    baseTreeSha: string,
    writes: readonly { path: string; mode: "100644" | "100755"; sha: string | null }[],
  ): Promise<string> {
    const baseCommit = [...this.commits.values()].find(
      (commit) => this.buildTreeHierarchy(commit.tree) === baseTreeSha,
    );
    const nextTree = new Map<string, FakeEntry>(baseCommit?.tree ?? []);
    for (const write of writes) {
      if (write.sha === null) {
        nextTree.delete(write.path);
      } else {
        const bytes = this.blobs.get(write.sha);
        if (bytes === undefined) {
          throw new Error(`unknown blob ${write.sha}`);
        }
        nextTree.set(write.path, { kind: "file", content: bytes, mode: write.mode });
      }
    }
    const sha = this.buildTreeHierarchy(nextTree);
    // Stash the materialized map by tree sha for createCommit.
    this.pendingTrees.set(sha, nextTree);
    return sha;
  }

  private readonly pendingTrees = new Map<string, Map<string, FakeEntry>>();

  async createCommit(input: {
    message: string;
    treeSha: string;
    parents: readonly string[];
  }): Promise<string> {
    const tree = this.pendingTrees.get(input.treeSha);
    if (tree === undefined) {
      throw new Error(`unknown tree ${input.treeSha}`);
    }
    const sha = hashHex(`commit:${this.nextCommitSeq++}:${input.treeSha}:${input.message}`);
    this.commits.set(sha, { sha, tree, parents: [...input.parents], message: input.message });
    return sha;
  }

  async createBranch(branch: string, sha: string): Promise<"created" | "exists"> {
    if (this.branches.has(branch)) {
      return "exists";
    }
    this.branches.set(branch, sha);
    return "created";
  }

  async createPull(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; url: string }> {
    const headSha = this.branches.get(input.head);
    const baseSha = this.branches.get(input.base) ?? "";
    if (headSha === undefined) {
      throw new Error(`createPull: unknown head branch ${input.head}`);
    }
    const number = this.nextPrNumber++;
    this.pulls.set(number, {
      number,
      state: "open",
      merged: false,
      draft: false,
      title: input.title,
      body: input.body,
      headRef: input.head,
      headSha,
      headRepoFullName: `${this.repo.owner}/${this.repo.name}`,
      baseRef: input.base,
      baseSha,
      author: { login: this.viewerLogin ?? "bot", type: "Bot" },
      files: [],
      requestedReviewers: [],
      comments: [],
      commits: [],
    });
    return {
      number,
      url: `https://github.com/${this.repo.owner}/${this.repo.name}/pull/${number}`,
    };
  }

  async updatePull(
    pullNumber: number,
    input: { state?: "closed"; base?: string; body?: string },
  ): Promise<void> {
    const pr = this.pulls.get(pullNumber);
    if (pr === undefined) {
      throw new Error(`pull #${pullNumber} not found`);
    }
    if (input.state !== undefined) {
      pr.state = input.state;
    }
    if (input.base !== undefined) {
      pr.baseRef = input.base;
      pr.baseSha = this.branches.get(input.base) ?? pr.baseSha;
    }
    if (input.body !== undefined) {
      pr.body = input.body;
    }
  }

  async mergePull(
    pullNumber: number,
    input: { sha: string; method: "squash" | "merge" | "rebase"; title: string },
  ): Promise<{ merged: boolean; sha: string }> {
    const pr = this.pulls.get(pullNumber);
    if (pr === undefined || pr.state !== "open" || pr.headSha !== input.sha || pr.refuseMerge) {
      return { merged: false, sha: "" };
    }
    const basePr = [...this.pulls.values()].find((p) => p.headRef === pr.baseRef);
    const headCommit = this.commits.get(pr.headSha);
    const mergedSha = hashHex(`merge:${pullNumber}:${input.sha}:${this.nextCommitSeq++}`);
    if (headCommit !== undefined) {
      this.commits.set(mergedSha, {
        sha: mergedSha,
        tree: new Map(headCommit.tree),
        parents: [basePr?.headSha ?? pr.baseSha, pr.headSha],
        message: input.title,
      });
    }
    pr.state = "closed";
    pr.merged = true;
    pr.mergeMethod = input.method;
    this.branches.set(pr.baseRef, mergedSha);
    if (basePr !== undefined) {
      basePr.headSha = mergedSha;
    }
    return { merged: true, sha: mergedSha };
  }

  async requestReviewers(pullNumber: number, reviewers: readonly string[]): Promise<void> {
    const pr = this.pulls.get(pullNumber);
    if (pr !== undefined) {
      pr.requestedReviewers.push(...reviewers);
    }
  }

  async createComment(issueNumber: number, body: string): Promise<void> {
    const pr = this.pulls.get(issueNumber);
    if (pr !== undefined) {
      pr.comments.push(body);
    }
  }
}

export class FakeCloudAgents implements CloudAgentClient {
  readonly launches: Array<{
    agentId: string;
    name: string;
    prompt: string;
    repoUrl: string;
    startingRef: string;
  }> = [];

  private readonly snapshots = new Map<string, CloudAgentSnapshot>();
  private readonly queue: FakeCloudBehavior[] = [];
  private nextId = 1;

  constructor(
    private readonly github: FakeGitHub,
    behaviors: FakeCloudBehavior[] = [],
  ) {
    this.queue.push(...behaviors);
  }

  enqueue(behavior: FakeCloudBehavior): void {
    this.queue.push(behavior);
  }

  setSnapshot(agentId: string, snapshot: Partial<CloudAgentSnapshot>): void {
    const current = this.snapshots.get(agentId);
    if (current !== undefined) {
      this.snapshots.set(agentId, { ...current, ...snapshot });
    }
  }

  async launch(input: {
    name: string;
    prompt: string;
    repoUrl: string;
    startingRef: string;
  }) {
    const seq = this.nextId++;
    const agentId = `bc-00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
    const url = `https://cursor.com/agents?id=${agentId}`;
    this.launches.push({ agentId, ...input });

    const behavior = this.queue.shift() ?? {};
    const branch = behavior.branch ?? `cursor/ci-fix-${seq}`;
    const baseSha = behavior.baseSha ?? input.startingRef;
    let pushedBranch: string | undefined;

    if (behavior.files !== undefined && Object.keys(behavior.files).length > 0) {
      this.github.commitOnBranch(branch, baseSha, behavior.files);
      pushedBranch = branch;
    }

    this.snapshots.set(agentId, {
      agentId,
      status: behavior.status ?? "finished",
      url,
      ...(pushedBranch === undefined ? {} : { branch: pushedBranch }),
      ...(behavior.result === undefined ? {} : { result: behavior.result }),
      ...(behavior.error === undefined ? {} : { error: behavior.error }),
    });

    return { agentId, url, watching: behavior.watching ?? true };
  }

  async get(agentId: string): Promise<CloudAgentSnapshot> {
    const snap = this.snapshots.get(agentId);
    if (snap === undefined) {
      throw new Error(`fake cloud agent ${agentId} not found`);
    }
    return snap;
  }
}

export type EvalFixture = {
  repo?: RepoRef;
  config?: Partial<AgentConfig>;
  baseSha?: string;
  headSha?: string;
  prNumber?: number;
  prTitle?: string;
  prBody?: string;
  prHeadRef?: string;
  prBaseRef?: string;
  prAuthor?: string;
  files: Record<string, string>;
  baseFiles?: Record<string, string>;
  changedFiles?: PullFile[];
  workflowName?: string;
  jobName?: string;
  failedSteps?: string[];
  log: string;
  cloudBehavior?: FakeCloudBehavior;
  /** Comments the author left on an earlier fix pull request after the agent asked for a contact. */
  earlierFeedback?: string[];
};

export async function openEvalFixture(fixture: EvalFixture): Promise<{
  deps: Deps;
  github: FakeGitHub;
  cloud: FakeCloudAgents;
  store: CaseStore;
  feedback: FakeFeedback;
  outcome: Outcome;
  record: CaseRecord;
}> {
  const repo = fixture.repo ?? { owner: "acme", name: "app" };
  const fullName = `${repo.owner}/${repo.name}`;
  const baseSha = fixture.baseSha ?? "1111111111111111111111111111111111111111";
  const headSha = fixture.headSha ?? "2222222222222222222222222222222222222222";
  const prNumber = fixture.prNumber ?? 42;
  const prHeadRef = fixture.prHeadRef ?? "feat/eval";
  const prBaseRef = fixture.prBaseRef ?? "main";

  const github = new FakeGitHub(repo);
  github.seedCommit({ sha: baseSha, files: fixture.baseFiles ?? fixture.files, message: "base" });
  github.seedCommit({ sha: headSha, files: fixture.files, parents: [baseSha], message: "head" });
  github.branches.set(prBaseRef, baseSha);

  github.seedPull({
    number: prNumber,
    state: "open",
    title: fixture.prTitle ?? "Feature change",
    body: fixture.prBody ?? "Implements feature change.",
    headRef: prHeadRef,
    headSha,
    headRepoFullName: fullName,
    baseRef: prBaseRef,
    baseSha,
    author: { login: fixture.prAuthor ?? "alice", type: "User" },
    files: fixture.changedFiles ?? [],
  });

  github.seedRun(
    {
      id: 9001,
      workflowId: 101,
      name: fixture.workflowName ?? "CI",
      event: "pull_request",
      status: "completed",
      conclusion: "failure",
      headBranch: prHeadRef,
      headSha,
      headRepoFullName: fullName,
      actor: { login: fixture.prAuthor ?? "alice", type: "User" },
      triggeringActor: { login: fixture.prAuthor ?? "alice", type: "User" },
    },
    [
      {
        id: 5001,
        name: fixture.jobName ?? "test",
        status: "completed",
        conclusion: "failure",
        steps: (fixture.failedSteps ?? ["Run tests"]).map((name) => ({
          name,
          conclusion: "failure",
        })),
      },
    ],
    { 5001: fixture.log },
  );

  const cloud = new FakeCloudAgents(
    github,
    fixture.cloudBehavior === undefined ? [] : [fixture.cloudBehavior],
  );
  const store = new CaseStore(memoryKv());
  const config: AgentConfig = {
    ...agentConfig,
    repos: [fullName],
    ...fixture.config,
  };
  const now = (): Date => new Date("2026-12-02T12:00:00Z");
  const feedback = new FakeFeedback({ settings: config.feedback, now });
  await seedEarlierFeedback(feedback, fullName, fixture.earlierFeedback ?? []);
  const deps: Deps = {
    api: github,
    store,
    config,
    cloud,
    feedback: feedback.feedback,
    now,
    log: () => {},
    simulated: true,
  };

  const outcome = await handleRunEvent(deps, 9001);
  if (outcome.kind !== "turn") {
    throw new Error(`fixture did not produce a turn: ${JSON.stringify(outcome)}`);
  }
  const effective = effectiveConfigFor(config, fullName);
  void effective;
  return { deps, github, cloud, store, feedback, outcome, record: outcome.record };
}

export async function evalCase(
  fixture: EvalFixture,
): Promise<{ message: string; workspaceFiles: Record<string, string> }> {
  const { outcome } = await openEvalFixture(fixture);
  if (outcome.kind !== "turn") {
    throw new Error(`eval fixture did not open a turn: ${outcome.kind}`);
  }
  return {
    message: outcome.message,
    workspaceFiles: {
      [EVAL_FIXTURE_FILE]: JSON.stringify(fixture, null, 2),
    },
  };
}

async function seedEarlierFeedback(
  fake: FakeFeedback,
  repo: string,
  comments: readonly string[],
): Promise<void> {
  const number = 41;
  await fake.feedback.workOpened({
    run: { id: "bc-00000000-0000-4000-8000-000000000041", url: null },
    subject: { type: "pull_request", repo, number, url: `https://github.com/${repo}/pull/${number}` },
    commits: [],
    ask: { login: "bob", emailsFrom: 40, headline: "An earlier fix." },
  });

  const source: IGitHubSource = {
    ownLogin: async () => null,
    commits: async () => [],
    emails: async () => [],
    comment: async () => {},
  };

  const closed = parseGitHubFeedback("pull_request", {
    action: "closed",
    repository: { full_name: repo },
    pull_request: { number, merged: true, head: { sha: "0".repeat(40) } },
  });
  if (closed !== undefined) {
    await fake.feedback.gitHubItem(closed, source);
  }

  for (const [index, body] of comments.entries()) {
    const item = parseGitHubFeedback("issue_comment", {
      action: "created",
      repository: { full_name: repo },
      issue: { number, pull_request: {} },
      comment: { id: index + 1, body, user: { login: "bob", type: "User" } },
    });
    if (item !== undefined) {
      await fake.feedback.gitHubItem(item, source);
    }
  }
}
