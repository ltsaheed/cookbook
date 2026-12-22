import { denyReason, type PathPolicy, type ProposedFile, type Violation } from "./door-policy.js";
import type { PullFile } from "./github.js";
import { diffLines } from "./line-diff.js";
import { normalizeRepoPath } from "./paths.js";
import type { FileWrite } from "./push-commit.js";
import { RepoTree } from "./repo-tree.js";
import type { Deps } from "./runtime.js";

type InspectedBranch = {
  proposed: ProposedFile[];
  writes: Map<string, FileWrite[]>;
  violations: Violation[];
};

const MAX_FILE_BYTES = 1_000_000;

export async function inspectCandidateBranch(input: {
  deps: Deps;
  baseSha: string;
  branchSha: string;
  files: readonly PullFile[];
  policy: PathPolicy;
  oneWayHints: ReadonlySet<string>;
}): Promise<InspectedBranch> {
  const result: InspectedBranch = { proposed: [], writes: new Map(), violations: [] };
  const fail = (path: string, rule: string, message: string): void => {
    result.violations.push({ path: path.slice(0, 300), rule, message });
  };

  // Check every path against the deny list before reading any blobs.
  for (const file of input.files) {
    for (const path of file.previousPath === undefined ? [file.path] : [file.path, file.previousPath]) {
      const normalized = normalizeRepoPath(path);
      if (!normalized.ok) {
        fail(path, "invalid-path", normalized.reason);
        continue;
      }
      const denied = denyReason(normalized.path, input.policy);
      if (denied !== undefined) {
        fail(normalized.path, "denied-path", denied);
      }
    }
  }
  if (result.violations.length > 0) {
    return result;
  }

  const baseTree = new RepoTree(input.deps.api, input.baseSha);
  const headTree = new RepoTree(input.deps.api, input.branchSha);

  for (const file of input.files) {
    if (file.status === "other") {
      fail(file.path, "unsupported-change", "only added, modified, removed, and renamed files are supported");
      continue;
    }

    const oldPath = file.previousPath ?? file.path;
    let before = "";
    let after = "";
    let mode: "100644" | "100755" = "100644";

    if (file.status === "modified" || file.status === "removed" || file.status === "renamed") {
      const read = await baseTree.readText(oldPath, MAX_FILE_BYTES);
      if (!read.ok) {
        fail(oldPath, "unsupported-change", `base file cannot be inspected (${read.detail})`);
        continue;
      }
      before = read.text;
      mode = read.mode;
    }

    if (file.status === "added" || file.status === "modified" || file.status === "renamed") {
      const read = await headTree.readText(file.path, MAX_FILE_BYTES);
      if (!read.ok) {
        fail(file.path, "unsupported-change", `candidate file cannot be inspected (${read.detail})`);
        continue;
      }
      after = read.text;
      mode = read.mode;
    }

    const diff = diffLines(before, after);
    const flaggedOneWay =
      input.oneWayHints.has(file.path.toLowerCase()) ||
      (file.previousPath !== undefined && input.oneWayHints.has(file.previousPath.toLowerCase()));

    result.proposed.push({
      path: file.path,
      status: file.status,
      ...(file.previousPath === undefined ? {} : { previousPath: file.previousPath }),
      diff,
      additions: diff.added.length,
      deletions: diff.removed.length,
      flaggedOneWay,
    });

    const fileWrites: FileWrite[] = [];
    if (file.status === "removed") {
      fileWrites.push({ path: file.path, content: null, mode });
    } else if (file.status === "renamed" && file.previousPath !== undefined) {
      fileWrites.push({ path: file.previousPath, content: null, mode });
      fileWrites.push({ path: file.path, content: after, mode });
    } else {
      fileWrites.push({ path: file.path, content: after, mode });
    }
    result.writes.set(file.path, fileWrites);
  }
  return result;
}
