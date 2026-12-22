import type { GitHubApi } from "./github.js";

export type FileWrite = {
  path: string;
  content: string | null;
  mode: "100644" | "100755";
};

export type PushResult =
  | { status: "created"; commitSha: string }
  | { status: "branch-exists" };

/**
 * Push one commit on a brand-new branch through the Git Data API.
 * Only regular files (`100644`/`100755`) and deletions are supported, and
 * existing branches are never moved or force-pushed.
 */
export async function pushCommit(
  api: GitHubApi,
  input: { parentSha: string; branch: string; message: string; writes: readonly FileWrite[] },
): Promise<PushResult> {
  if (input.writes.length === 0) {
    throw new Error("refusing to push an empty commit");
  }
  if ((await api.getBranchSha(input.branch)) !== null) {
    return { status: "branch-exists" };
  }

  const parent = await api.getCommit(input.parentSha);
  const treeWrites = [];
  for (const write of input.writes) {
    treeWrites.push({
      path: write.path,
      mode: write.mode,
      sha: write.content === null ? null : await api.createBlob(write.content),
    });
  }

  const treeSha = await api.createTree(parent.treeSha, treeWrites);
  const commitSha = await api.createCommit({
    message: input.message,
    treeSha,
    parents: [input.parentSha],
  });

  const created = await api.createBranch(input.branch, commitSha);
  return created === "exists" ? { status: "branch-exists" } : { status: "created", commitSha };
}
