import { minimatch } from "minimatch";

/**
 * Shared path validation and glob matching for all policy gates.
 * Negation (`!`) and comment (`#`) prefixes are disabled so a glob can never
 * invert or silence a rule.
 */

const MAX_PATH_CHARS = 300;
const MAX_SEGMENT_CHARS = 120;
const FORBIDDEN_PATH_CHARS = /[\u0000-\u001f\u007f\\:*?"<>|]/;
const INVISIBLE_OR_BIDI = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

export type PathResult = { ok: true; path: string } | { ok: false; reason: string };

/** Validate a repository-relative file path without silently rewriting it. */
export function normalizeRepoPath(input: string): PathResult {
  if (typeof input !== "string" || input.length === 0) {
    return { ok: false, reason: "path is empty" };
  }
  if (input.length > MAX_PATH_CHARS) {
    return { ok: false, reason: `path is longer than ${MAX_PATH_CHARS} characters` };
  }
  if (input !== input.normalize("NFC")) {
    return { ok: false, reason: "path is not NFC-normalized" };
  }
  if (FORBIDDEN_PATH_CHARS.test(input) || INVISIBLE_OR_BIDI.test(input)) {
    return { ok: false, reason: "path contains a control, invisible, or reserved character" };
  }
  if (input.startsWith("/") || input.endsWith("/")) {
    return { ok: false, reason: "path must be repository-relative and name a file" };
  }

  const segments = input.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      return { ok: false, reason: "path contains an empty, '.', or '..' segment" };
    }
    if (segment.length > MAX_SEGMENT_CHARS) {
      return { ok: false, reason: "path segment is too long" };
    }
    if (segment !== segment.trim() || segment.endsWith(".")) {
      return { ok: false, reason: "path segment has leading or trailing space, or a trailing dot" };
    }

    const lower = segment.toLowerCase();
    if (lower === ".git" || lower === "git~1") {
      return { ok: false, reason: "path enters a .git directory" };
    }
  }

  return { ok: true, path: segments.join("/") };
}

const MATCH_OPTIONS = { dot: true, nocase: true, nonegate: true, nocomment: true } as const;

export function matchesAny(path: string, globs: readonly string[]): boolean {
  return firstMatch(path, globs) !== undefined;
}

export function firstMatch(path: string, globs: readonly string[]): string | undefined {
  for (const glob of globs) {
    if (minimatch(path, glob, MATCH_OPTIONS)) {
      return glob;
    }
  }
  return undefined;
}

/** Branch globs are case-sensitive, matching Git refs. */
export function matchesBranch(branch: string, globs: readonly string[]): boolean {
  return globs.some((glob) =>
    minimatch(branch, glob, { dot: true, nonegate: true, nocomment: true }),
  );
}
