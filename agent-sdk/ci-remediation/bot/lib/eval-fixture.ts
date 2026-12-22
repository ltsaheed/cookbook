import { type AgentConfig, agentConfig, effectiveConfigFor } from "./config.js";
import { FakeCloudAgents, type FakeCloudBehavior } from "./fake-cloud-agents.js";
import { FakeFeedback } from "./fake-feedback.js";
import { FakeGitHub } from "./fake-github.js";
import type { IGitHubSource } from "./feedback/collect.js";
import { parseGitHubFeedback } from "./feedback/github-events.js";
import type { PullFile, RepoRef } from "./github.js";
import type { Outcome } from "./outcome.js";
import { handleRunEvent } from "./remediation.js";
import type { Deps } from "./runtime.js";
import { type CaseRecord, CaseStore, memoryKv } from "./state.js";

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

export const EVAL_FIXTURE_FILE = "ci-fixer/eval-fixture.json";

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
