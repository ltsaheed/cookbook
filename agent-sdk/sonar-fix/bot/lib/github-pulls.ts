import type { GitHubHandle } from "@grok/agent-sdk/channels/github";
import { z } from "zod";
import type { GitHubActor, IPullCommit } from "./feedback/github-events.js";

const PAGE_SIZE = 100;
/** GitHub lists at most 250 commits of a pull request. */
const MAX_PAGES = 3;

const userSchema = z.object({ login: z.string().min(1), type: z.string().optional() });

const commitsSchema = z.array(
  z.object({
    sha: z.string(),
    author: userSchema.nullish().catch(null),
    commit: z.object({ author: z.object({ email: z.string().nullish() }).nullish() }),
    parents: z.array(z.unknown()),
  }),
);

const pullsSchema = z.array(
  z.object({
    number: z.number().int().positive(),
    merged_at: z.string().nullish(),
    base: z.object({ ref: z.string() }),
    user: userSchema.nullish(),
  }),
);

interface ICommit extends IPullCommit {
  email: string | undefined;
}

export interface IMergedPull {
  number: number;
  author: GitHubActor;
}

/** The pull request calls that feedback needs, for one repository. */
export interface IPullsApi {
  ownLogin(): Promise<string | null>;
  commits(pullNumber: number): Promise<ICommit[]>;
  /** Emails on the commits that `login` wrote in a pull request. */
  emails(pullNumber: number, login: string): Promise<string[]>;
  /** The pull request that brought a commit into `branch`. */
  mergedPull(sha: string, branch: string): Promise<IMergedPull | undefined>;
  comment(pullNumber: number, body: string): Promise<void>;
}

export function openPulls(github: Pick<GitHubHandle, "request">, repo: string): IPullsApi {
  const get = async (path: string): Promise<unknown> =>
    (await github.request({ method: "GET", path })).body;

  const commits = async (pullNumber: number): Promise<ICommit[]> => {
    const found: ICommit[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const query = `per_page=${PAGE_SIZE}&page=${page}`;
      const body = await get(`/repos/${repo}/pulls/${pullNumber}/commits?${query}`);
      const batch = commitsSchema.parse(body).map((raw) => ({
        sha: raw.sha,
        author: raw.author ?? null,
        email: raw.commit.author?.email ?? undefined,
        isMerge: raw.parents.length > 1,
      }));
      found.push(...batch);
      if (batch.length < PAGE_SIZE) {
        break;
      }
    }
    return found;
  };

  return {
    commits,

    async ownLogin() {
      try {
        return userSchema.parse(await get("/user")).login;
      } catch {
        // App tokens have no user. Their comments are marked as written by a bot.
        return null;
      }
    },

    async emails(pullNumber, login) {
      const wanted = login.toLowerCase();
      return (await commits(pullNumber)).flatMap(({ author, email }) =>
        author?.login.toLowerCase() === wanted && email !== undefined ? [email] : [],
      );
    },

    async mergedPull(sha, branch) {
      const pulls = pullsSchema.parse(await get(`/repos/${repo}/commits/${sha}/pulls`));
      const merged = pulls.find((pull) => Boolean(pull.merged_at) && pull.base.ref === branch);
      if (merged?.user === undefined || merged.user === null) {
        return undefined;
      }
      return { number: merged.number, author: merged.user };
    },

    async comment(pullNumber, body) {
      await github.request({
        method: "POST",
        path: `/repos/${repo}/issues/${pullNumber}/comments`,
        body: { body },
      });
    },
  };
}
