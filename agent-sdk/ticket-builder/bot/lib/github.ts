import { z } from "zod";

export interface IOctokit {
  request(route: string, parameters?: Record<string, unknown>): Promise<{ data: unknown }>;
}

interface IPullRef {
  owner: string;
  repo: string;
  number: number;
}

const PER_PAGE = 100;
/** GitHub lists at most 250 commits of one pull request. */
const MAX_COMMIT_PAGES = 3;

const viewerSchema = z.object({ login: z.string() });

const commitsSchema = z.array(
  z.object({
    author: z.object({ login: z.string().optional() }).nullish(),
    commit: z.object({ author: z.object({ email: z.string().optional() }).nullish() }),
  }),
);

/** Login of the account this agent uses, or null when GitHub does not say, as for an app. */
export async function viewerLogin(octokit: IOctokit): Promise<string | null> {
  try {
    const { data } = await octokit.request("GET /user");
    return viewerSchema.parse(data).login;
  } catch {
    return null;
  }
}

/** Emails on the commits that one person wrote in a pull request. */
export async function commitEmails(
  octokit: IOctokit,
  pull: IPullRef,
  login: string,
): Promise<string[]> {
  const emails: string[] = [];
  for (let page = 1; page <= MAX_COMMIT_PAGES; page += 1) {
    const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}/commits", {
      owner: pull.owner,
      repo: pull.repo,
      pull_number: pull.number,
      per_page: PER_PAGE,
      page,
    });
    const commits = commitsSchema.parse(data);
    for (const { author, commit } of commits) {
      const email = commit.author?.email;
      if (author?.login === login && email !== undefined) {
        emails.push(email);
      }
    }
    if (commits.length < PER_PAGE) {
      break;
    }
  }
  return emails;
}

export async function commentOnPull(
  octokit: IOctokit,
  pull: IPullRef,
  body: string,
): Promise<void> {
  await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
    owner: pull.owner,
    repo: pull.repo,
    issue_number: pull.number,
    body,
  });
}
