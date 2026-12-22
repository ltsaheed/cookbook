import type { HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";
import type { IFeedback, IFeedbackSettings } from "./feedback/collect.js";
import { isAutomation, pullSubject } from "./feedback/github-events.js";
import type { FeedbackWork } from "./feedback/record.js";
import type { IPullsApi } from "./github-pulls.js";
import type { FixRun } from "./run.js";

/**
 * The agent opens its pull request from the cloud VM with `gh`, so host code never sees the call.
 * It recognizes the pull request when GitHub reports it, by the branch name in
 * `bot/instructions.md` and a build this agent started on.
 */
const FIX_BRANCH = /^cursor-sonar\/gha-build-(\d+)-([0-9a-f]{8})$/;

const openedSchema = z.object({
  action: z.literal("opened"),
  repository: z.object({ full_name: z.string().min(1) }),
  pull_request: z.object({
    number: z.number().int().positive(),
    head: z.object({
      ref: z.string(),
      sha: z.string(),
      repo: z.object({ full_name: z.string() }).nullish(),
    }),
  }),
});

const buildSchema = z.object({
  sha: z.string(),
  branch: z.string(),
  url: z.string().nullable(),
});

export interface IOpenedFix {
  repo: string;
  number: number;
  headSha: string;
  buildId: string;
  shortSha: string;
}

interface ITrackDeps {
  kv: Pick<HostKvApi, "get">;
  pulls: IPullsApi;
  feedback: Pick<IFeedback, "workOpened">;
  settings: Pick<IFeedbackSettings, "ignoredLogins">;
  log(event: string, fields: Record<string, string | number>): void;
}

/** Remember a build before its fix starts, so that the fix's pull request can be tied to it. */
export async function rememberBuild(
  kv: Pick<HostKvApi, "put">,
  run: Pick<FixRun, "repo" | "buildId" | "sha" | "branch" | "defaultBranch" | "url">,
): Promise<void> {
  await kv.put(buildKey(run.repo, String(run.buildId)), {
    sha: run.sha,
    branch: run.defaultBranch ?? run.branch,
    url: run.url ?? null,
  });
}

/** Undefined unless the webhook says that a pull request opened from one of the fix branches. */
export function parseOpenedFix(payload: unknown): IOpenedFix | undefined {
  const event = openedSchema.safeParse(payload).data;
  const [, buildId, shortSha] = FIX_BRANCH.exec(event?.pull_request.head.ref ?? "") ?? [];
  if (event === undefined || buildId === undefined || shortSha === undefined) {
    return undefined;
  }

  const repo = event.repository.full_name;
  const { number, head } = event.pull_request;
  if (head.repo?.full_name.toLowerCase() !== repo.toLowerCase()) {
    return undefined;
  }
  return { repo, number, headSha: head.sha, buildId, shortSha };
}

/** Start collecting feedback on a fix. False when this agent did not start a fix for its build. */
export async function trackFix(deps: ITrackDeps, fix: IOpenedFix): Promise<boolean> {
  const build = buildSchema.safeParse(await deps.kv.get(buildKey(fix.repo, fix.buildId))).data;
  if (build === undefined || !build.sha.startsWith(fix.shortSha)) {
    return false;
  }

  await deps.feedback.workOpened({
    run: { id: fix.buildId, url: build.url },
    subject: pullSubject(fix.repo, fix.number),
    commits: await agentCommits(deps, fix),
    ask: await whoToAsk(deps, fix, build),
  });
  return true;
}

/** Every commit on the pull request when it opens is the agent's own. */
async function agentCommits(deps: ITrackDeps, fix: IOpenedFix): Promise<string[]> {
  try {
    const commits = await deps.pulls.commits(fix.number);
    return [...new Set([...commits.map((commit) => commit.sha), fix.headSha])];
  } catch (error) {
    logFailure(deps, "feedback-commits-failed", fix, error);
    return [fix.headSha];
  }
}

/** The author of the merged pull request that the build ran on. */
async function whoToAsk(
  deps: ITrackDeps,
  fix: IOpenedFix,
  build: z.infer<typeof buildSchema>,
): Promise<FeedbackWork["ask"]> {
  try {
    const merged = await deps.pulls.mergedPull(build.sha, build.branch);
    if (merged === undefined || isAutomation(merged.author, null, deps.settings.ignoredLogins)) {
      return undefined;
    }

    const link = (number: number, label: string): string =>
      `<https://github.com/${fix.repo}/pull/${number}|${label}>`;
    const opened = link(fix.number, `${fix.repo}#${fix.number}`);
    const source = link(merged.number, `#${merged.number}`);
    return {
      login: merged.author.login,
      emailsFrom: merged.number,
      headline:
        `The SonarQube fix agent opened ${opened} ` +
        `to follow up on your pull request ${source}.`,
    };
  } catch (error) {
    logFailure(deps, "feedback-author-failed", fix, error);
    return undefined;
  }
}

function logFailure(deps: ITrackDeps, event: string, fix: IOpenedFix, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  deps.log(event, { repo: fix.repo, number: fix.number, error: message });
}

function buildKey(repo: string, buildId: string): string {
  return `feedback/v1/build/${repo.toLowerCase()}/${buildId}`;
}
