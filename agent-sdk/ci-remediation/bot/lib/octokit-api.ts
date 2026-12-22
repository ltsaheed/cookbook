import type {
  CheckRun,
  GitHubApi,
  PullCommit,
  PullFile,
  RepoRef,
  TreeEntry,
  WorkflowJob,
} from "./github.js";
import {
  asArray,
  asNullableString,
  asNumber,
  asRecord,
  asString,
  mapFile,
  mapJob,
  mapPull,
  mapPullCommit,
  mapRun,
} from "./github-payloads.js";

export type OctokitLike = {
  request(route: string, parameters?: Record<string, unknown>): Promise<{ data: unknown }>;
};

const MAX_PAGES = 10;

export function octokitGitHubApi(octokit: OctokitLike, repo: RepoRef): GitHubApi {
  const base = { owner: repo.owner, repo: repo.name };

  return {
    repo,

    async getDefaultBranch() {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}", base);
      return asString(asRecord(data).default_branch, "main");
    },

    async getViewerLogin() {
      try {
        const { data } = await octokit.request("GET /user");
        return asNullableString(asRecord(data).login);
      } catch {
        return null;
      }
    },

    async getWorkflowRun(runId) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs/{run_id}", {
        ...base,
        run_id: runId,
      });
      return mapRun(asRecord(data));
    },

    async listWorkflowRunsForSha(sha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs", {
        ...base,
        head_sha: sha,
        per_page: 100,
      });
      return asArray(asRecord(data).workflow_runs).map(mapRun);
    },

    async listRunJobs(runId) {
      const jobs: WorkflowJob[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs",
          { ...base, run_id: runId, per_page: 100, page },
        );
        const batch = asArray(asRecord(data).jobs).map(mapJob);
        jobs.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return jobs;
    },

    async getJobLog(jobId) {
      try {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs",
          { ...base, job_id: jobId },
        );
        if (typeof data === "string") {
          return data;
        }
        if (data instanceof ArrayBuffer) {
          return new TextDecoder("utf-8").decode(new Uint8Array(data));
        }
        return null;
      } catch (error) {
        const status = errorStatus(error);
        if (status === 404 || status === 410) {
          return null;
        }
        throw error;
      }
    },

    async listPullsByHead(headBranch) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls", {
        ...base,
        state: "open",
        head: `${repo.owner}:${headBranch}`,
        per_page: 20,
      });
      return asArray(data).map(mapPull);
    },

    async getPull(pullNumber) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
        ...base,
        pull_number: pullNumber,
      });
      return mapPull(asRecord(data));
    },

    async listPullFiles(pullNumber) {
      const files: PullFile[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}/files",
          { ...base, pull_number: pullNumber, per_page: 100, page },
        );
        const batch = asArray(data).map(mapFile);
        files.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return files;
    },

    async listPullCommits(pullNumber) {
      const commits: PullCommit[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}/commits",
          { ...base, pull_number: pullNumber, per_page: 100, page },
        );
        const batch = asArray(data).map(mapPullCommit);
        commits.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return commits;
    },

    async compareCommits(baseRef, headRef) {
      const { data } = await octokit.request(
        "GET /repos/{owner}/{repo}/compare/{basehead}",
        { ...base, basehead: `${baseRef}...${headRef}` },
      );
      const raw = asRecord(data);
      const mergeBase = asRecord(raw.merge_base_commit);
      return {
        mergeBaseSha: asString(mergeBase.sha),
        files: asArray(raw.files).map(mapFile),
      };
    },

    async listCheckRuns(sha) {
      const runs: CheckRun[] = [];
      let total = 0;

      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data } = await octokit.request(
          "GET /repos/{owner}/{repo}/commits/{ref}/check-runs",
          { ...base, ref: sha, per_page: 100, page },
        );

        const raw = asRecord(data);
        total = asNumber(raw.total_count, total);
        const batch = asArray(raw.check_runs).map((run) => ({
          id: asNumber(run.id),
          name: asString(run.name),
          status: asString(run.status),
          conclusion: asNullableString(run.conclusion),
        }));

        runs.push(...batch);
        if (batch.length < 100 || runs.length >= total) {
          break;
        }
      }

      return { runs, complete: runs.length >= total };
    },

    async getCombinedStatus(sha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/status", {
        ...base,
        ref: sha,
      });

      const raw = asRecord(data);
      if (asNumber(raw.total_count) === 0) {
        return "none";
      }

      switch (raw.state) {
        case "success":
          return "success";
        case "failure":
        case "error":
          return "failure";
        default:
          return "pending";
      }
    },

    async getBranchSha(branch) {
      try {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/ref/{ref}", {
          ...base,
          ref: `heads/${branch}`,
        });
        return asNullableString(asRecord(asRecord(data).object).sha);
      } catch (error) {
        if (errorStatus(error) === 404) {
          return null;
        }
        throw error;
      }
    },

    async getCommit(sha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
        ...base,
        commit_sha: sha,
      });
      const raw = asRecord(data);
      return { sha: asString(raw.sha, sha), treeSha: asString(asRecord(raw.tree).sha) };
    },

    async getTree(treeSha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
        ...base,
        tree_sha: treeSha,
      });

      const raw = asRecord(data);
      const entries: TreeEntry[] = asArray(raw.tree).map((entry) => ({
        path: asString(entry.path),
        mode: asString(entry.mode),
        type: entry.type === "tree" ? "tree" : entry.type === "commit" ? "commit" : "blob",
        sha: asString(entry.sha),
        ...(typeof entry.size === "number" ? { size: entry.size } : {}),
      }));

      return { entries, truncated: raw.truncated === true };
    },

    async getBlob(blobSha) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
        ...base,
        file_sha: blobSha,
      });
      const raw = asRecord(data);
      const content = asString(raw.content);
      return raw.encoding === "base64"
        ? new Uint8Array(Buffer.from(content.replace(/\s+/g, ""), "base64"))
        : new TextEncoder().encode(content);
    },

    async createBlob(content) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/git/blobs", {
        ...base,
        content,
        encoding: "utf-8",
      });
      return asString(asRecord(data).sha);
    },

    async createTree(baseTreeSha, entries) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/git/trees", {
        ...base,
        base_tree: baseTreeSha,
        tree: entries.map((entry) => ({
          path: entry.path,
          mode: entry.mode,
          type: "blob",
          sha: entry.sha,
        })),
      });
      return asString(asRecord(data).sha);
    },

    async createCommit(input) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/git/commits", {
        ...base,
        message: input.message,
        tree: input.treeSha,
        parents: input.parents,
      });
      return asString(asRecord(data).sha);
    },

    async createBranch(branch, sha) {
      try {
        await octokit.request("POST /repos/{owner}/{repo}/git/refs", {
          ...base,
          ref: `refs/heads/${branch}`,
          sha,
        });
        return "created";
      } catch (error) {
        if (errorStatus(error) === 422) {
          return "exists";
        }
        throw error;
      }
    },

    async createPull(input) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/pulls", {
        ...base,
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
      });
      const raw = asRecord(data);
      return { number: asNumber(raw.number), url: asString(raw.html_url) };
    },

    async updatePull(pullNumber, input) {
      await octokit.request("PATCH /repos/{owner}/{repo}/pulls/{pull_number}", {
        ...base,
        pull_number: pullNumber,
        ...input,
      });
    },

    async mergePull(pullNumber, input) {
      try {
        const { data } = await octokit.request(
          "PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge",
          {
            ...base,
            pull_number: pullNumber,
            sha: input.sha,
            merge_method: input.method,
            commit_title: input.title,
          },
        );
        const raw = asRecord(data);
        return { merged: raw.merged === true, sha: asString(raw.sha) };
      } catch (error) {
        const status = errorStatus(error);
        if (status === 405 || status === 409) {
          return { merged: false, sha: "" };
        }
        throw error;
      }
    },

    async requestReviewers(pullNumber, reviewers) {
      if (reviewers.length === 0) {
        return;
      }
      try {
        await octokit.request(
          "POST /repos/{owner}/{repo}/pulls/{pull_number}/requested_reviewers",
          { ...base, pull_number: pullNumber, reviewers: [...reviewers] },
        );
      } catch (error) {
        if (errorStatus(error) !== 422) {
          throw error;
        }
      }
    },

    async createComment(issueNumber, body) {
      await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
        ...base,
        issue_number: issueNumber,
        body,
      });
    },
  };
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}
