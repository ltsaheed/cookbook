import { FakeGitRepo, hashHex } from "./fake-git-repo.js";
import type {
  CheckRun,
  GitHubApi,
  PullCommit,
  PullFile,
  PullRequest,
  RepoRef,
  WorkflowJob,
  WorkflowRun,
} from "./github.js";

type CombinedStatus = "success" | "failure" | "pending" | "none";

type FakePullState = PullRequest & {
  files: PullFile[];
  requestedReviewers: string[];
  comments: string[];
  commits: PullCommit[];
  mergeMethod?: string;
  refuseMerge?: boolean;
};

export class FakeGitHub extends FakeGitRepo implements GitHubApi {
  readonly repo: RepoRef;
  defaultBranch = "main";
  viewerLogin: string | null = "ci-remediator[bot]";

  readonly pulls = new Map<number, FakePullState>();
  readonly runs = new Map<number, WorkflowRun>();
  readonly jobs = new Map<number, WorkflowJob[]>();
  readonly logs = new Map<number, string>();
  readonly checkRuns = new Map<string, { runs: CheckRun[]; complete: boolean }>();
  readonly combinedStatuses = new Map<string, CombinedStatus>();

  private nextPrNumber = 100;

  constructor(repo: RepoRef = { owner: "acme", name: "app" }) {
    super();
    this.repo = repo;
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

  async listCheckRuns(sha: string) {
    return this.checkRuns.get(sha) ?? { runs: [], complete: true };
  }

  async getCombinedStatus(sha: string): Promise<CombinedStatus> {
    return this.combinedStatuses.get(sha) ?? "none";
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
