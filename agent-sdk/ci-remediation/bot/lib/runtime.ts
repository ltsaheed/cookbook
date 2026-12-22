import type { CloudAgentStatus } from "@grok/agent-sdk/extensions/cursor-cloud-agents";
import type { AgentConfig } from "./config.js";
import type { IFeedback } from "./feedback/collect.js";
import type { GitHubApi, RepoRef } from "./github.js";
import { withLock } from "./lock.js";
import {
  attemptToken,
  type CaseRecord,
  type CaseStatus,
  type CaseStore,
  caseKey,
} from "./state.js";

export type CloudLaunchResult = {
  agentId: string;
  url: string;
  watching: boolean;
};

export type CloudAgentSnapshot = {
  agentId: string;
  status: CloudAgentStatus;
  url: string;
  branch?: string;
  result?: string;
  error?: string;
};

export type CloudAgentClient = {
  launch(input: {
    name: string;
    prompt: string;
    repoUrl: string;
    startingRef: string;
  }): Promise<CloudLaunchResult>;
  get(agentId: string): Promise<CloudAgentSnapshot>;
};

export type Deps = {
  api: GitHubApi;
  store: CaseStore;
  config: AgentConfig;
  cloud: CloudAgentClient;
  feedback: IFeedback;
  now(): Date;
  log(event: string, fields?: Record<string, string | number | boolean | undefined>): void;
  simulated: boolean;
};

export type Scope = {
  deps: Deps;
  repo: RepoRef;
  prNumber: number;
  attempt: string;
};

export type Refusal = { ok: false; error: string };

export function refusal(error: string): Refusal {
  return { ok: false, error };
}

export function isRefusal(value: unknown): value is Refusal {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { ok?: unknown }).ok === false &&
    typeof (value as { error?: unknown }).error === "string"
  );
}

const STALE: Record<CaseStatus, string | undefined> = {
  triaging: undefined,
  fixing: undefined,
  "fix-open": undefined,
  "awaiting-human": undefined,
  merged: undefined,
  "no-fix": undefined,
  escalated: undefined,
  superseded:
    "The pull request has new commits since this session started, so this session is over. Stop.",
};

function check(scope: Scope, record: CaseRecord | undefined): CaseRecord | Refusal {
  if (record === undefined) {
    return refusal("No CI failure is bound to this session. Stop.");
  }
  if (attemptToken(record) !== scope.attempt) {
    return refusal("A newer attempt has replaced this session. Stop.");
  }
  const stale = STALE[record.status];
  return stale === undefined ? record : refusal(stale);
}

export async function loadCase(scope: Scope): Promise<CaseRecord | Refusal> {
  return check(scope, await scope.deps.store.load(scope.repo, scope.prNumber));
}

export async function withCase<T>(
  scope: Scope,
  task: (record: CaseRecord) => Promise<T>,
): Promise<T | Refusal> {
  return withLock(caseKey(scope.repo, scope.prNumber), async () => {
    const record = check(scope, await scope.deps.store.load(scope.repo, scope.prNumber));
    return isRefusal(record) ? record : task(record);
  });
}
