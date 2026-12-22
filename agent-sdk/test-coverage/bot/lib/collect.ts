import {
  prompt,
  type AuthContext,
  type ChannelSession,
  type HostContext,
  type HostGitHubClient,
  type SendMessageFn,
} from "@grok/agent-sdk";
import { REPOS } from "./config.js";
import { inWindow, lookbackMs, windowLabel, youngerThan } from "./window.js";

const SCHEDULE = "weekdays";
const OPEN_PR_WAIT_DAYS = 7;
export const BRANCH_PREFIX = "cursor/tests-";
const PAGE = 30;
// Search indexing trails merges, so each run reaches back past the previous
// run's start to pick up merges that run could not see yet.
const SEARCH_LAG_MS = 3_600_000;

type Octokit = Awaited<ReturnType<HostGitHubClient["getOctokit"]>>;

export type CoverageRun = {
  day: string;
  window: string;
  prompt: string;
  files: Record<string, string>;
};

/** Names the one session that every run on a UTC day (`yyyy-mm-dd`) shares. */
export function runToken(day: string): string {
  return `test-coverage:${day}`;
}

export function startRun(
  send: SendMessageFn,
  run: CoverageRun,
  auth: AuthContext | null,
): Promise<ChannelSession> {
  return send(run.prompt, {
    auth,
    title: `Test coverage ${run.day}`,
    continuationToken: runToken(run.day),
    admission: "coalesce",
    workspaceFiles: run.files,
  });
}

export function runFromTarget(target: unknown): CoverageRun | undefined {
  if (!isRecord(target)) {
    return undefined;
  }
  if (
    typeof target.day !== "string" ||
    typeof target.window !== "string" ||
    typeof target.prompt !== "string"
  ) {
    return undefined;
  }
  if (!isRecord(target.files)) {
    return undefined;
  }

  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(target.files)) {
    if (typeof content !== "string") {
      return undefined;
    }
    files[path] = content;
  }

  return { day: target.day, window: target.window, prompt: target.prompt, files };
}

export async function collectCoverage(
  host: HostContext,
  now: Date = new Date(),
): Promise<CoverageRun> {
  if (REPOS.length === 0) {
    throw new Error("REPOS is empty");
  }

  const lookback = lookbackMs(SCHEDULE, now);
  const window = windowLabel(now, lookback);
  const day = now.toISOString().slice(0, 10);
  const octokit = await host.github.getOctokit();

  const sections: string[] = [];
  for (const name of REPOS) {
    sections.push(await collectRepo(octokit, name, now, lookback));
  }

  return {
    day,
    window,
    prompt: coveragePrompt(REPOS, window),
    files: {
      "run/window.txt": `${window}\n`,
      "run/repos.txt": `${REPOS.join("\n")}\n`,
      "run/merges.md": `${sections.join("\n\n")}\n`,
    },
  };
}

function coveragePrompt(repos: readonly string[], window: string): string {
  return prompt`
    Test coverage for ${repos.join(", ")} (${window}).
    Read run/. Call record_coverage once for each repository.
  `;
}

// Branches are named cursor/tests-<yyyymmdd>, so descending names list the
// newest first and the 7-day wait always fits in one page.
const REPO_QUERY = `
  query TestCoverageRepo($owner: String!, $repo: String!, $merged: String!, $page: Int!) {
    repository(owner: $owner, name: $repo) {
      refs(
        refPrefix: "refs/heads/"
        query: "${BRANCH_PREFIX}"
        first: $page
        orderBy: { field: ALPHABETICAL, direction: DESC }
      ) {
        nodes {
          name
          associatedPullRequests(states: OPEN, first: 5) {
            nodes { number createdAt }
          }
        }
      }
    }
    search(query: $merged, type: ISSUE, first: $page) {
      issueCount
      nodes {
        ... on PullRequest {
          number
          title
          url
          mergedAt
          files(first: $page) { nodes { path } }
        }
      }
    }
  }
`;

type OpenPull = { number: number; createdAt: string };

type BranchRef = {
  name: string;
  associatedPullRequests: { nodes: (OpenPull | null)[] };
};

type MergeFile = { path: string };

type MergePull = {
  number?: number;
  title?: string;
  url?: string;
  mergedAt?: string | null;
  files?: { nodes: (MergeFile | null)[] } | null;
};

type RepoQueryResult = {
  repository: {
    refs: { nodes: (BranchRef | null)[] } | null;
  } | null;
  search: {
    issueCount: number;
    nodes: (MergePull | null)[];
  };
};

async function collectRepo(
  octokit: Octokit,
  name: string,
  now: Date,
  lookback: number,
): Promise<string> {
  const repo = splitRepo(name);
  const searchLookback = lookback + SEARCH_LAG_MS;
  const since = new Date(now.getTime() - searchLookback).toISOString().slice(0, 19);
  const data = await octokit.graphql<RepoQueryResult>(REPO_QUERY, {
    ...repo,
    merged: `repo:${name} is:pr is:merged merged:>=${since}+00:00`,
    page: PAGE,
  });
  if (data.repository === null) {
    throw new Error(`repository not found or not accessible: ${name}`);
  }

  const waiting = present(data.repository.refs?.nodes)
    .filter((ref) => ref.name.startsWith(BRANCH_PREFIX))
    .flatMap((ref) => present(ref.associatedPullRequests.nodes))
    .find((pull) => youngerThan(pull.createdAt, now, OPEN_PR_WAIT_DAYS));
  if (waiting !== undefined) {
    return [`## ${name}`, "status: waiting", `open: #${waiting.number}`].join("\n");
  }

  const lines = [`## ${name}`];
  const merges = present(data.search.nodes).filter((pull) =>
    inWindow(pull.mergedAt, now, searchLookback),
  );
  lines.push(merges.length === 0 ? "status: no-merges" : "status: ready");
  if (data.search.issueCount > data.search.nodes.length) {
    lines.push(
      `truncated: listed ${data.search.nodes.length} of ${data.search.issueCount} merged pull requests`,
    );
  }

  for (const merge of merges) {
    lines.push(
      "",
      `### #${merge.number ?? ""} ${oneLine(merge.title ?? "")}`,
      `url: ${merge.url ?? ""}`,
      `merged: ${merge.mergedAt ?? ""}`,
      `files: ${present(merge.files?.nodes)
        .map((file) => file.path)
        .join(", ")}`,
    );
  }

  return lines.join("\n");
}

function splitRepo(fullName: string): { owner: string; repo: string } {
  const [owner, repo] = fullName.split("/");
  if (owner === undefined || repo === undefined || owner === "" || repo === "") {
    throw new Error(`invalid repo: ${fullName}`);
  }
  return { owner, repo };
}

function oneLine(text: string): string {
  return text.replaceAll("\r", " ").replaceAll("\n", " ");
}

function present<T>(nodes: readonly (T | null)[] | null | undefined): T[] {
  if (nodes === null || nodes === undefined) {
    return [];
  }
  return nodes.filter((node): node is T => node !== null);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
