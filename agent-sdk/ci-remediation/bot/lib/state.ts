import type { HostKvApi, JsonValue } from "@grok/agent-sdk";
import type { ClassifiedFile, Door } from "./door-policy.js";
import { type RepoRef, repoFullName } from "./github.js";

export type CaseStatus =
  | "triaging"
  | "fixing"
  | "fix-open"
  | "awaiting-human"
  | "merged"
  | "no-fix"
  | "escalated"
  | "superseded";

export type FixPr = {
  number: number;
  branch: string;
  /** Commit SHA pushed and classified by `finalize_fix`. Merge is pinned here. */
  sha: string;
  parentSha: string;
  baseBranch: string;
  door: Door;
  files: ClassifiedFile[];
  state: "open" | "merged" | "closed";
  after?: "green" | "red";
};

export type FixStack = { twoWay?: FixPr; oneWay?: FixPr };

export type FailedRunRecord = {
  id: number;
  workflowId: number;
  name: string;
  failedJobs: string[];
};

export type CloudAgentRun = {
  id: string;
  url: string;
  watching: boolean;
  /** Triage's fallback diagnosis in case the Cloud Agent stops without JSON. */
  triageRootCause: string;
  triageEvidence: string;
  triageOneWayFiles: string[];
  launchedAt: string;
};

export type PreviousFix = {
  attempt: number;
  sha: string;
  prs: number[];
  failedRunIds: number[];
};

export type CaseRecord = {
  version: 2;
  repo: RepoRef;
  pr: { number: number; headRef: string; baseRef: string; baseSha: string; author: string };
  headSha: string;
  /** Expected head SHA of the failing PR (`headSha`, or merge commit after Part 1 merges). */
  expectedHeadSha: string;
  failedRuns: FailedRunRecord[];
  status: CaseStatus;
  attempt: number;
  totalAttempts: number;
  cloudAgent?: CloudAgentRun;
  fix?: FixStack;
  previousFix?: PreviousFix;
  lastGate?: string;
  budgetNotified?: boolean;
  turnLost?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type KvLike = Pick<HostKvApi, "get" | "put">;

const PREFIX = "ci-remediator/v2/case";

export function caseKey(repo: RepoRef, prNumber: number): string {
  return `${PREFIX}/${repoFullName(repo).toLowerCase()}/${prNumber}`;
}

export function caseRef(repo: RepoRef, prNumber: number): string {
  return `${repoFullName(repo)}#${prNumber}`;
}

export function parseCaseRef(ref: string): { repo: RepoRef; prNumber: number } | undefined {
  const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)#(\d{1,9})$/.exec(ref);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return undefined;
  }
  return { repo: { owner: match[1], name: match[2] }, prNumber: Number(match[3]) };
}

export function attemptToken(record: Pick<CaseRecord, "headSha" | "attempt">): string {
  return `${record.headSha}:${record.attempt}`;
}

function isCaseRecord(value: unknown): value is CaseRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { version?: unknown }).version === 2 &&
    typeof (value as { headSha?: unknown }).headSha === "string" &&
    typeof (value as { status?: unknown }).status === "string"
  );
}

export class CaseStore {
  constructor(
    private readonly kv: KvLike,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async load(repo: RepoRef, prNumber: number): Promise<CaseRecord | undefined> {
    const value = await this.kv.get(caseKey(repo, prNumber));
    return isCaseRecord(value) ? value : undefined;
  }

  async save(record: CaseRecord): Promise<void> {
    record.updatedAt = this.now().toISOString();
    const value = JSON.parse(JSON.stringify(record)) as JsonValue;
    await this.kv.put(caseKey(record.repo, record.pr.number), value);
  }
}

export function memoryKv(): KvLike {
  const values = new Map<string, string>();
  return {
    async get(key) {
      const value = values.get(key);
      return value === undefined ? undefined : (JSON.parse(value) as JsonValue);
    },
    async put(key, value) {
      values.set(key, JSON.stringify(value));
    },
  };
}

const locks = new Map<string, Promise<unknown>>();

/** Serialize per-PR state updates in-process (KV has no compare-and-set). */
export async function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  locks.set(key, settled);
  try {
    return await run;
  } finally {
    if (locks.get(key) === settled) {
      locks.delete(key);
    }
  }
}

export function stackPrs(stack: FixStack | undefined): FixPr[] {
  return [stack?.twoWay, stack?.oneWay].filter((pr): pr is FixPr => pr !== undefined);
}
