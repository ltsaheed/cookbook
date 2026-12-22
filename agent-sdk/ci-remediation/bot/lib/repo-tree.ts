import type { GitHubApi, TreeEntry } from "./github.js";

export type ResolvedEntry =
  | { kind: "missing" }
  | { kind: "file"; mode: "100644" | "100755"; sha: string; size: number }
  | { kind: "dir"; sha: string }
  | { kind: "symlink" }
  | { kind: "submodule" }
  | { kind: "blocked"; at: string; why: "symlink" | "submodule" | "file" };

export type TreeReadResult =
  | { ok: true; text: string; mode: "100644" | "100755"; sha: string }
  | { ok: false; reason: "missing" | "not-a-file" | "too-large" | "binary"; detail: string };

/** Git Trees reader. Does not follow symlinks or submodules. */
export class RepoTree {
  private rootTree: Promise<string> | undefined;
  private readonly trees = new Map<string, Promise<TreeEntry[]>>();

  constructor(
    private readonly api: GitHubApi,
    readonly commitSha: string,
  ) {}

  private root(): Promise<string> {
    this.rootTree ??= this.api.getCommit(this.commitSha).then((commit) => commit.treeSha);
    return this.rootTree;
  }

  private tree(sha: string): Promise<TreeEntry[]> {
    let cached = this.trees.get(sha);
    if (cached === undefined) {
      cached = this.api.getTree(sha).then((tree) => tree.entries);
      this.trees.set(sha, cached);
    }
    return cached;
  }

  async resolve(path: string): Promise<ResolvedEntry> {
    let treeSha = await this.root();
    if (path === "") {
      return { kind: "dir", sha: treeSha };
    }

    const segments = path.split("/");
    for (let index = 0; index < segments.length; index += 1) {
      const entries = await this.tree(treeSha);
      const entry = entries.find((candidate) => candidate.path === segments[index]);
      if (entry === undefined) {
        return { kind: "missing" };
      }

      const kind = entryKind(entry);
      if (index < segments.length - 1) {
        if (kind !== "dir") {
          return { kind: "blocked", at: segments.slice(0, index + 1).join("/"), why: kind };
        }
        treeSha = entry.sha;
        continue;
      }

      switch (kind) {
        case "dir":
          return { kind: "dir", sha: entry.sha };
        case "symlink":
          return { kind: "symlink" };
        case "submodule":
          return { kind: "submodule" };
        case "file":
          return {
            kind: "file",
            mode: entry.mode === "100755" ? "100755" : "100644",
            sha: entry.sha,
            size: entry.size ?? 0,
          };
        default: {
          const unreachable: never = kind;
          throw new Error(`unhandled entry kind: ${String(unreachable)}`);
        }
      }
    }

    return { kind: "missing" };
  }

  async readText(path: string, maxBytes: number): Promise<TreeReadResult> {
    const resolved = await this.resolve(path);
    if (resolved.kind === "missing") {
      return { ok: false, reason: "missing", detail: "no such file at this commit" };
    }
    if (resolved.kind !== "file") {
      const what = resolved.kind === "blocked" ? `${resolved.at} is a ${resolved.why}` : resolved.kind;
      return { ok: false, reason: "not-a-file", detail: `not a regular file (${what})` };
    }
    if (resolved.size > maxBytes) {
      return {
        ok: false,
        reason: "too-large",
        detail: `file is ${resolved.size} bytes, above the ${maxBytes} byte limit`,
      };
    }

    const bytes = await this.api.getBlob(resolved.sha);
    if (bytes.length > maxBytes) {
      return { ok: false, reason: "too-large", detail: "file is above the size limit" };
    }
    if (bytes.includes(0)) {
      return { ok: false, reason: "binary", detail: "file is binary" };
    }

    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { ok: true, text, mode: resolved.mode, sha: resolved.sha };
    } catch {
      return { ok: false, reason: "binary", detail: "file is not valid UTF-8" };
    }
  }
}

function entryKind(entry: TreeEntry): "file" | "dir" | "symlink" | "submodule" {
  if (entry.type === "tree") {
    return "dir";
  }
  if (entry.type === "commit" || entry.mode === "160000") {
    return "submodule";
  }
  return entry.mode === "120000" ? "symlink" : "file";
}
