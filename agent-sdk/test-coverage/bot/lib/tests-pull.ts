import type { HostGitHubClient } from "@grok/agent-sdk";
import { z } from "zod";
import { BRANCH_PREFIX, runToken } from "./collect.js";
import type { IFeedback, IGitHubSource } from "./feedback/collect.js";
import {
  type GitHubActor,
  isAutomation,
  type IPullCommit,
  pullSubject,
} from "./feedback/github-events.js";
import { stripUnsafeChars } from "./redact.js";

/**
 * The pull requests that turn a proposal into tests. This agent never opens one: a person or a
 * coding agent does, on a `cursor/tests-*` branch, so host code recognises them by that branch.
 */

const RUN_DAY = /^(\d{4})(\d{2})(\d{2})(?!\d)/;
const MAX_FILES = 10;
const MAX_PATH_CHARS = 120;
/** Slack rejects a section over 3,000 characters. This leaves room for the rest of the ask. */
const MAX_LIST_CHARS = 2_000;

const openedSchema = z.object({
  action: z.literal("opened"),
  repository: z.object({ full_name: z.string().min(1) }),
  pull_request: z.object({
    number: z.number().int().positive(),
    created_at: z.iso.datetime({ offset: true }),
    user: z.object({ login: z.string().min(1), type: z.string().optional() }).nullish(),
    head: z.object({
      ref: z.string(),
      repo: z.object({ full_name: z.string() }).nullish(),
    }),
  }),
});

export type Octokit = Awaited<ReturnType<HostGitHubClient["getOctokit"]>>;

export interface IPullRef {
  owner: string;
  repo: string;
  number: number;
}

export interface IOpenedTestsPull {
  repo: string;
  number: number;
  author: GitHubActor | undefined;
  /** Session token of the run whose day is in the branch name, or the day the pull opened. */
  runId: string;
}

interface IPullFile {
  filename: string;
  status: string;
}

/** Undefined unless the event opens a tests pull request from a branch in the same repository. */
export function parseOpenedTestsPull(
  eventName: string,
  payload: unknown,
): IOpenedTestsPull | undefined {
  const event = eventName === "pull_request" ? openedSchema.safeParse(payload).data : undefined;
  if (event === undefined) {
    return undefined;
  }

  const { repository, pull_request: pull } = event;
  const isFork = pull.head.repo?.full_name.toLowerCase() !== repository.full_name.toLowerCase();
  if (isFork || !pull.head.ref.startsWith(BRANCH_PREFIX)) {
    return undefined;
  }

  const [, year, month, day] = RUN_DAY.exec(pull.head.ref.slice(BRANCH_PREFIX.length)) ?? [];
  const openedDay = new Date(pull.created_at).toISOString().slice(0, 10);
  return {
    repo: repository.full_name,
    number: pull.number,
    author: pull.user ?? undefined,
    runId: runToken(day === undefined ? openedDay : `${year}-${month}-${day}`),
  };
}

/** Remember a tests pull request, so that later comments and its outcome are collected. */
export async function trackTestsPull(
  feedback: Pick<IFeedback, "workOpened">,
  pull: IOpenedTestsPull,
  source: Pick<IGitHubSource, "ownLogin" | "commits">,
  ignoredLogins: readonly string[],
): Promise<void> {
  const { author } = pull;
  const subject = pullSubject(pull.repo, pull.number);
  const isPerson =
    author !== undefined && !isAutomation(author, await source.ownLogin(), ignoredLogins);

  await feedback.workOpened({
    run: { id: pull.runId, url: null },
    subject,
    commits: await openingCommits(source),
    ask: {
      login: isPerson ? author.login : undefined,
      emailsFrom: pull.number,
      headline:
        `*<${subject.url}|${pull.repo}#${pull.number}>* adds tests suggested by the ` +
        "test coverage agent.",
    },
  });
}

export function testsPullSource(octokit: Octokit, pull: IPullRef): IGitHubSource {
  const base = { owner: pull.owner, repo: pull.repo };
  const listCommits = (pullNumber: number) =>
    octokit.paginate(octokit.rest.pulls.listCommits, {
      ...base,
      pull_number: pullNumber,
      per_page: 100,
    });

  return {
    async ownLogin() {
      try {
        return (await octokit.rest.users.getAuthenticated()).data.login;
      } catch {
        // An app token has no user. GitHub marks what the app itself writes as a bot's.
        return null;
      }
    },
    async commits() {
      const commits = await listCommits(pull.number);
      return commits.map((commit): IPullCommit => ({
        sha: commit.sha,
        author: commit.author?.login
          ? { login: commit.author.login, type: commit.author.type }
          : null,
        isMerge: commit.parents.length > 1,
      }));
    },
    async emails(pullNumber, login) {
      const wanted = login.toLowerCase();
      const commits = await listCommits(pullNumber);
      return commits.flatMap(({ author, commit }) => {
        const email = commit.author?.email;
        return author?.login?.toLowerCase() === wanted && email ? [email] : [];
      });
    },
    async comment(body) {
      await octokit.rest.issues.createComment({ ...base, issue_number: pull.number, body });
    },
    async details() {
      const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
        ...base,
        pull_number: pull.number,
        per_page: 100,
      });
      return coveredFiles(files);
    },
  };
}

/** Slack list of the files in a tests pull request. Paths are untrusted, so they are escaped. */
export function coveredFiles(files: readonly IPullFile[]): string {
  const paths = files.filter((file) => file.status !== "removed").map((file) => file.filename);
  if (paths.length === 0) {
    return "";
  }

  const lines: string[] = [];
  let length = 0;
  for (const path of paths.slice(0, MAX_FILES)) {
    const line = `• \`${escapePath(path)}\``;
    length += line.length;
    if (length > MAX_LIST_CHARS) {
      break;
    }
    lines.push(line);
  }

  const hidden = paths.length - lines.length;
  if (hidden > 0) {
    lines.push(`and ${hidden} more`);
  }
  return ["Files covered:", ...lines].join("\n");
}

/** Empty when GitHub cannot be read, which leaves `changedByHuman` unknown. */
async function openingCommits(source: Pick<IGitHubSource, "commits">): Promise<string[]> {
  try {
    return (await source.commits()).map((commit) => commit.sha);
  } catch (error) {
    console.warn("[test-coverage] could not list the commits of a tests pull request", error);
    return [];
  }
}

function escapePath(path: string): string {
  const safe = stripUnsafeChars(path).replace(/[`\n\t]/g, "");
  const short = safe.length > MAX_PATH_CHARS ? `…${safe.slice(1 - MAX_PATH_CHARS)}` : safe;
  return short.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
