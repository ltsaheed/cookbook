import type { Limits, RiskyContent } from "./config.js";
import { countAssertions, markersIn, riskMarkers, SUPPRESSION_MARKERS } from "./content-markers.js";
import {
  BUILTIN_DENY_PATHS,
  BUILTIN_ONE_WAY_PATHS,
  isTestPath,
  SECRET_PATHS,
} from "./door-paths.js";
import type { FileStatus } from "./github.js";
import type { LineDiff } from "./line-diff.js";
import { firstMatch, normalizeRepoPath } from "./paths.js";
import { findSecrets, hasInvisibleChars } from "./redact.js";

/**
 * Deterministic door policy.
 *
 * Code decides whether a change may be pushed at all, and whether each file is
 * a two-way door (small, reversible, may auto-merge) or a one-way door (waits
 * for a human). The triage or Cloud Agent can escalate a file to one-way, and
 * can never make a file two-way or lift a denial.
 */

export type Door = "one-way" | "two-way";

export type PathPolicy = {
  denyPaths: readonly string[];
  oneWayPaths: readonly string[];
  riskyContent: RiskyContent;
};

export type ProposedFile = {
  path: string;
  status: FileStatus;
  previousPath?: string;
  diff?: LineDiff;
  additions: number;
  deletions: number;
  /** Escalation hint from triage or the Cloud Agent. Can only make a file stricter. */
  flaggedOneWay?: boolean;
};

export type Violation = { path?: string; rule: string; message: string };

export type ClassifiedFile = {
  path: string;
  status: FileStatus;
  previousPath?: string;
  additions: number;
  deletions: number;
  door: Door;
  reasons: string[];
};

export type Classification =
  | { ok: false; violations: Violation[] }
  | { ok: true; door: Door; files: ClassifiedFile[] };

export type DoorLimits = Pick<
  Limits,
  "maxFiles" | "maxChangedLines" | "twoWayMaxFiles" | "twoWayMaxChangedLines"
>;

export function denyReason(path: string, policy: PathPolicy): string | undefined {
  const secret = firstMatch(path, SECRET_PATHS);
  if (secret !== undefined) {
    return `secret-shaped file (${secret})`;
  }
  const builtin = firstMatch(path, BUILTIN_DENY_PATHS);
  if (builtin !== undefined) {
    return `protected path (${builtin})`;
  }
  const configured = firstMatch(path, policy.denyPaths);
  return configured === undefined ? undefined : `denied by configuration (${configured})`;
}

/**
 * Run every path, content, and size gate over a change.
 * Any violation rejects the whole change (no partial acceptance).
 */
export function classifyChange(
  files: readonly ProposedFile[],
  policy: PathPolicy,
  limits: DoorLimits,
): Classification {
  const violations: Violation[] = [];
  if (files.length === 0) {
    return { ok: false, violations: [{ rule: "empty", message: "the change touches no files" }] };
  }

  const seen = new Set<string>();
  for (const file of files) {
    for (const path of file.previousPath === undefined ? [file.path] : [file.path, file.previousPath]) {
      const normalized = normalizeRepoPath(path);
      if (!normalized.ok) {
        violations.push({ path, rule: "invalid-path", message: normalized.reason });
        continue;
      }
      const denied = denyReason(path, policy);
      if (denied !== undefined) {
        violations.push({ path, rule: "denied-path", message: denied });
      }
    }

    const key = file.path.toLowerCase();
    if (seen.has(key)) {
      violations.push({ path: file.path, rule: "duplicate-path", message: "path is listed twice" });
    }
    seen.add(key);

    if (file.status === "other") {
      violations.push({
        path: file.path,
        rule: "unsupported-change",
        message: "only added, modified, removed, and renamed files are supported",
      });
    }
    if ((file.status === "removed" || file.status === "renamed") && isTestPath(file.previousPath ?? file.path)) {
      violations.push({
        path: file.path,
        rule: "test-deletion",
        message: "deleting or renaming a test file is not allowed",
      });
    }
    if (file.diff !== undefined) {
      const added = file.diff.added.join("\n");
      const secrets = findSecrets(added);
      if (secrets.length > 0) {
        violations.push({
          path: file.path,
          rule: "secret-content",
          message: `added lines look like a credential (${secrets.join(", ")})`,
        });
      }

      const risks = policy.riskyContent === "reject" ? riskMarkers(file.diff) : [];
      if (risks.length > 0) {
        violations.push({
          path: file.path,
          rule: "risky-content",
          message: `added lines reach outside the code under test (${risks.join(", ")}), which a fix may not add`,
        });
      }

      if (hasInvisibleChars(added)) {
        violations.push({
          path: file.path,
          rule: "invisible-content",
          message: "added lines contain invisible or bidirectional control characters",
        });
      }
    }
  }

  const changedLines = files.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (files.length > limits.maxFiles) {
    violations.push({
      rule: "too-many-files",
      message: `${files.length} files changed, above the limit of ${limits.maxFiles}`,
    });
  }
  if (changedLines > limits.maxChangedLines) {
    violations.push({
      rule: "too-many-lines",
      message: `${changedLines} lines changed, above the limit of ${limits.maxChangedLines}`,
    });
  }

  if (violations.length > 0) {
    return { ok: false, violations };
  }

  const classified: ClassifiedFile[] = files.map((file) => {
    const reasons = oneWayReasons(file, policy);
    return {
      path: file.path,
      status: file.status,
      ...(file.previousPath === undefined ? {} : { previousPath: file.previousPath }),
      additions: file.additions,
      deletions: file.deletions,
      door: reasons.length > 0 ? "one-way" : "two-way",
      reasons,
    };
  });

  // The two-way part must stay within the two-way size cap; otherwise all of it is one-way.
  const twoWay = classified.filter((file) => file.door === "two-way");
  const twoWayLines = twoWay.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (twoWay.length > limits.twoWayMaxFiles || twoWayLines > limits.twoWayMaxChangedLines) {
    const reason = `the two-way part is above the size cap (${limits.twoWayMaxFiles} files, ${limits.twoWayMaxChangedLines} lines)`;
    for (const file of twoWay) {
      file.door = "one-way";
      file.reasons.push(reason);
    }
  }

  return {
    ok: true,
    door: classified.some((file) => file.door === "one-way") ? "one-way" : "two-way",
    files: classified,
  };
}

function oneWayReasons(file: ProposedFile, policy: PathPolicy): string[] {
  const reasons: string[] = [];
  const builtin = firstMatch(file.path, BUILTIN_ONE_WAY_PATHS);
  if (builtin !== undefined) {
    reasons.push(`path always needs review (${builtin})`);
  }
  const configured = firstMatch(file.path, policy.oneWayPaths);
  if (configured !== undefined) {
    reasons.push(`path needs review by configuration (${configured})`);
  }

  if (file.status === "removed") {
    reasons.push("deletes a file");
  }
  if (file.status === "renamed") {
    reasons.push("renames a file");
  }
  if (file.flaggedOneWay === true) {
    reasons.push("flagged for review by the agent");
  }

  if (file.diff === undefined) {
    reasons.push("the content of the change could not be inspected");
    return reasons;
  }

  reasons.push(...markersIn(file.diff.added, SUPPRESSION_MARKERS));
  reasons.push(...riskMarkers(file.diff));
  if (
    isTestPath(file.path) &&
    countAssertions(file.diff.removed) > countAssertions(file.diff.added)
  ) {
    reasons.push("removes test assertions");
  }

  return reasons;
}
