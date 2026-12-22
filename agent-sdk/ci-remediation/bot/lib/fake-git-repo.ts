import { createHash } from "node:crypto";
import type { FileStatus, PullFile, TreeEntry } from "./github.js";
import { diffLines } from "./line-diff.js";

type FakeCommit = { sha: string; tree: Map<string, FakeEntry>; parents: string[]; message: string };
type FakeEntry =
  | { kind: "file"; content: Uint8Array; mode: "100644" | "100755" }
  | { kind: "symlink"; target: string }
  | { kind: "submodule"; commit: string };

/** In-memory commits, branches, trees and blobs behind `FakeGitHub`. */
export class FakeGitRepo {
  readonly commits = new Map<string, FakeCommit>();
  readonly branches = new Map<string, string>();

  private readonly blobs = new Map<string, Uint8Array>();
  private readonly trees = new Map<string, TreeEntry[]>();
  private readonly pendingTrees = new Map<string, Map<string, FakeEntry>>();
  protected nextCommitSeq = 1;

  seedCommit(input: {
    sha: string;
    files: Record<string, string | Uint8Array | FakeEntry>;
    parents?: string[];
    message?: string;
  }): string {
    const tree = new Map<string, FakeEntry>();
    for (const [path, value] of Object.entries(input.files)) {
      if (typeof value === "string") {
        tree.set(path, { kind: "file", content: encode(value), mode: "100644" });
      } else if (value instanceof Uint8Array) {
        tree.set(path, { kind: "file", content: value, mode: "100644" });
      } else {
        tree.set(path, value);
      }
    }

    this.commits.set(input.sha, {
      sha: input.sha,
      tree,
      parents: input.parents ?? [],
      message: input.message ?? "seed",
    });

    return input.sha;
  }

  commitOnBranch(
    branch: string,
    parentSha: string,
    changes: Record<string, string | null>,
    message = "cloud agent commit",
  ): string {
    const parent = this.commits.get(parentSha);
    if (parent === undefined) {
      throw new Error(`unknown parent commit ${parentSha}`);
    }

    const tree = new Map(parent.tree);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) {
        tree.delete(path);
      } else {
        tree.set(path, { kind: "file", content: encode(content), mode: "100644" });
      }
    }

    const sha = hashHex(`commit:${this.nextCommitSeq++}:${branch}:${parentSha}:${message}`);
    this.commits.set(sha, { sha, tree, parents: [parentSha], message });
    this.branches.set(branch, sha);

    return sha;
  }

  async compareCommits(baseRef: string, headRef: string) {
    const baseSha = this.branches.get(baseRef) ?? baseRef;
    const headSha = this.branches.get(headRef) ?? headRef;
    const baseCommit = this.commits.get(baseSha);
    const headCommit = this.commits.get(headSha);
    if (baseCommit === undefined || headCommit === undefined) {
      throw new Error(`compareCommits: unknown ref ${baseRef}...${headRef}`);
    }

    const allPaths = new Set([...baseCommit.tree.keys(), ...headCommit.tree.keys()]);
    const files: PullFile[] = [];
    for (const path of [...allPaths].sort()) {
      const before = baseCommit.tree.get(path);
      const after = headCommit.tree.get(path);
      if (before === undefined && after !== undefined) {
        const text = after.kind === "file" ? decode(after.content) : "";
        const diff = diffLines("", text);
        files.push({ path, status: "added", additions: diff.added.length, deletions: 0 });
      } else if (before !== undefined && after === undefined) {
        const text = before.kind === "file" ? decode(before.content) : "";
        const diff = diffLines(text, "");
        files.push({ path, status: "removed", additions: 0, deletions: diff.removed.length });
      } else if (before !== undefined && after !== undefined) {
        const bText = before.kind === "file" ? decode(before.content) : JSON.stringify(before);
        const aText = after.kind === "file" ? decode(after.content) : JSON.stringify(after);
        if (bText !== aText) {
          const diff = diffLines(bText, aText);
          const status: FileStatus = "modified";
          files.push({
            path,
            status,
            additions: diff.added.length,
            deletions: diff.removed.length,
          });
        }
      }
    }

    return { mergeBaseSha: this.mergeBase(baseSha, headSha), files };
  }

  async getBranchSha(branch: string): Promise<string | null> {
    return this.branches.get(branch) ?? null;
  }

  async getCommit(sha: string) {
    const commit = this.commits.get(sha);
    if (commit === undefined) {
      throw new Error(`commit ${sha} not found`);
    }
    return { sha: commit.sha, treeSha: this.buildTreeHierarchy(commit.tree) };
  }

  async getTree(treeSha: string) {
    const entries = this.trees.get(treeSha);
    if (entries === undefined) {
      throw new Error(`tree ${treeSha} not found`);
    }
    return { entries, truncated: false };
  }

  async getBlob(blobSha: string): Promise<Uint8Array> {
    const bytes = this.blobs.get(blobSha);
    if (bytes === undefined) {
      throw new Error(`blob ${blobSha} not found`);
    }
    return bytes;
  }

  async createBlob(content: string): Promise<string> {
    const bytes = encode(content);
    const sha = hashHex(`blob:${content}`);
    this.blobs.set(sha, bytes);
    return sha;
  }

  async createTree(
    baseTreeSha: string,
    writes: readonly { path: string; mode: "100644" | "100755"; sha: string | null }[],
  ): Promise<string> {
    const baseCommit = [...this.commits.values()].find(
      (commit) => this.buildTreeHierarchy(commit.tree) === baseTreeSha,
    );
    const nextTree = new Map<string, FakeEntry>(baseCommit?.tree ?? []);
    for (const write of writes) {
      if (write.sha === null) {
        nextTree.delete(write.path);
      } else {
        const bytes = this.blobs.get(write.sha);
        if (bytes === undefined) {
          throw new Error(`unknown blob ${write.sha}`);
        }
        nextTree.set(write.path, { kind: "file", content: bytes, mode: write.mode });
      }
    }

    const sha = this.buildTreeHierarchy(nextTree);
    // Stash the materialized map by tree sha for createCommit.
    this.pendingTrees.set(sha, nextTree);

    return sha;
  }

  async createCommit(input: {
    message: string;
    treeSha: string;
    parents: readonly string[];
  }): Promise<string> {
    const tree = this.pendingTrees.get(input.treeSha);
    if (tree === undefined) {
      throw new Error(`unknown tree ${input.treeSha}`);
    }
    const sha = hashHex(`commit:${this.nextCommitSeq++}:${input.treeSha}:${input.message}`);
    this.commits.set(sha, { sha, tree, parents: [...input.parents], message: input.message });
    return sha;
  }

  async createBranch(branch: string, sha: string): Promise<"created" | "exists"> {
    if (this.branches.has(branch)) {
      return "exists";
    }
    this.branches.set(branch, sha);
    return "created";
  }

  private buildTreeHierarchy(files: Map<string, FakeEntry>): string {
    const byDir = new Map<string, TreeEntry[]>();
    const ensureDir = (dir: string): TreeEntry[] => {
      let list = byDir.get(dir);
      if (list === undefined) {
        list = [];
        byDir.set(dir, list);
      }
      return list;
    };
    ensureDir("");

    const childDirs = new Map<string, Set<string>>();
    for (const [path, entry] of files.entries()) {
      const parts = path.split("/");
      for (let i = 0; i < parts.length - 1; i += 1) {
        const parentDir = parts.slice(0, i).join("/");
        const childDir = parts.slice(0, i + 1).join("/");
        let set = childDirs.get(parentDir);
        if (set === undefined) {
          set = new Set();
          childDirs.set(parentDir, set);
        }
        set.add(childDir);
        ensureDir(childDir);
      }

      const dir = parts.slice(0, -1).join("/");
      const name = parts[parts.length - 1] ?? path;
      if (entry.kind === "file") {
        const sha = hashHex(`blob:${path}:${decode(entry.content)}`);
        this.blobs.set(sha, entry.content);
        ensureDir(dir).push({
          path: name,
          mode: entry.mode,
          type: "blob",
          sha,
          size: entry.content.length,
        });
      } else if (entry.kind === "symlink") {
        const bytes = encode(entry.target);
        const sha = hashHex(`sym:${path}:${entry.target}`);
        this.blobs.set(sha, bytes);
        ensureDir(dir).push({ path: name, mode: "120000", type: "blob", sha, size: bytes.length });
      } else {
        ensureDir(dir).push({ path: name, mode: "160000", type: "commit", sha: entry.commit });
      }
    }

    const depth = (dir: string): number => (dir === "" ? 0 : dir.split("/").length);
    const dirs = [...byDir.keys()].sort((a, b) => depth(b) - depth(a));
    const dirShas = new Map<string, string>();

    for (const dir of dirs) {
      const entries = [...(byDir.get(dir) ?? [])];
      for (const child of childDirs.get(dir) ?? []) {
        const childName = child.split("/").pop() ?? child;
        entries.push({ path: childName, mode: "040000", type: "tree", sha: dirShas.get(child) ?? "" });
      }
      entries.sort((a, b) => a.path.localeCompare(b.path));
      const sha = hashHex(`tree:${dir}:${JSON.stringify(entries)}`);
      this.trees.set(sha, entries);
      dirShas.set(dir, sha);
    }

    return dirShas.get("") ?? "";
  }

  private ancestorsOf(sha: string): Set<string> {
    const seen = new Set<string>();
    const stack = [sha];

    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || seen.has(current)) {
        continue;
      }
      seen.add(current);
      const commit = this.commits.get(current);
      if (commit !== undefined) {
        stack.push(...commit.parents);
      }
    }

    return seen;
  }

  private mergeBase(a: string, b: string): string {
    const ancA = this.ancestorsOf(a);
    const queue = [b];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined || visited.has(cur)) {
        continue;
      }
      if (ancA.has(cur)) {
        return cur;
      }

      visited.add(cur);
      const commit = this.commits.get(cur);
      if (commit !== undefined) {
        queue.push(...commit.parents);
      }
    }

    return "";
  }
}

export function hashHex(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}
