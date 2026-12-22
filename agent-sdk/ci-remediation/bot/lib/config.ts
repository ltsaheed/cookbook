/**
 * Single TypeScript configuration for this CI remediation agent.
 *
 * Edit this file directly for your organization and watched repositories.
 * All repos on one GitHub channel must share one GitHub owner.
 */

import type { IFeedbackSettings } from "./feedback/collect.js";

export type Mode = "fix-pr" | "comment-only";
export type MergeMethod = "squash" | "merge" | "rebase";
export type RiskyContent = "reject" | "review";

export type Limits = {
  /** Hard cap on files in one fix. Larger fixes are rejected, not split. */
  maxFiles: number;
  maxChangedLines: number;
  twoWayMaxFiles: number;
  twoWayMaxChangedLines: number;
  maxRetries: number;
  maxAttemptsPerPr: number;
  maxLogChars: number;
  maxFileChars: number;
};

export type RepoOverride = {
  enabled?: boolean;
  mode?: Mode;
  autoMerge?: boolean;
  maxRetries?: number;
  riskyContent?: RiskyContent;
  denyPaths?: readonly string[];
  oneWayPaths?: readonly string[];
};

export type AgentConfig = {
  /** `owner/name` of every repository the agent watches. Must share one owner. */
  repos: readonly string[];
  allowedAuthors?: readonly string[];
  mode: Mode;
  includeDrafts: boolean;
  autoMerge: { enabled: boolean; method: MergeMethod };
  protectedBranches: readonly string[];
  /** Prefix of every fix branch this agent creates. Must end with `/`. */
  fixBranchPrefix: string;
  limits: Limits;
  denyPaths: readonly string[];
  oneWayPaths: readonly string[];
  /**
   * How to handle added lines that execute processes, access the network,
   * read env/secrets, or decode payloads:
   * - `"reject"` refuses the fix (safe default since fix CI runs before review).
   * - `"review"` pushes it as a one-way door for human review.
   */
  riskyContent: RiskyContent;
  perRepo?: Readonly<Record<string, RepoOverride>>;
  /** Who to ask for feedback, how often, and who may export it. */
  feedback: IFeedbackSettings;
};

export const DEFAULT_LIMITS: Limits = {
  maxFiles: 8,
  maxChangedLines: 200,
  twoWayMaxFiles: 3,
  twoWayMaxChangedLines: 60,
  maxRetries: 2,
  maxAttemptsPerPr: 6,
  maxLogChars: 30_000,
  maxFileChars: 60_000,
};

export const HOSTING_EGRESS_DOMAINS: string[] = [
  "api.github.com",
  "*.actions.githubusercontent.com",
  "*.blob.core.windows.net",
];

export const agentConfig: AgentConfig = {
  repos: ["acme/checkout", "acme/payments"],
  mode: "fix-pr",
  includeDrafts: false,
  autoMerge: { enabled: false, method: "squash" },
  protectedBranches: ["main", "master", "release/**", "releases/**"],
  fixBranchPrefix: "ci-fix/",
  limits: { ...DEFAULT_LIMITS },
  denyPaths: [],
  oneWayPaths: ["**/billing/**", "**/pricing/**"],
  riskyContent: "reject",
  perRepo: {},
  feedback: {
    enabled: true,
    slackUserIds: {},
    lookupByEmail: true,
    requestContact: true,
    ask: { sampleRate: 1, minGapHours: 24 },
    ignoredLogins: [],
    exportUserIds: [],
  },
};

export type EffectiveRepoConfig = {
  enabled: boolean;
  mode: Mode;
  autoMerge: { enabled: boolean; method: MergeMethod };
  limits: Limits;
  denyPaths: readonly string[];
  oneWayPaths: readonly string[];
  riskyContent: RiskyContent;
  protectedBranches: readonly string[];
  fixBranchPrefix: string;
};

export function watchesRepo(config: Pick<AgentConfig, "repos">, fullName: string): boolean {
  const wanted = fullName.toLowerCase();
  return config.repos.some((repo) => repo.toLowerCase() === wanted);
}

export function effectiveConfigFor(config: AgentConfig, repoFullName: string): EffectiveRepoConfig {
  const wanted = repoFullName.toLowerCase();
  const entry = Object.entries(config.perRepo ?? {}).find(([key]) => key.toLowerCase() === wanted);
  const override = entry?.[1];

  return {
    enabled: override?.enabled ?? true,
    mode: override?.mode ?? config.mode,
    autoMerge: {
      enabled: override?.autoMerge ?? config.autoMerge.enabled,
      method: config.autoMerge.method,
    },
    limits: {
      ...config.limits,
      maxRetries: override?.maxRetries ?? config.limits.maxRetries,
    },
    denyPaths: [...new Set([...config.denyPaths, ...(override?.denyPaths ?? [])])],
    oneWayPaths: [...new Set([...config.oneWayPaths, ...(override?.oneWayPaths ?? [])])],
    riskyContent: override?.riskyContent ?? config.riskyContent,
    protectedBranches: config.protectedBranches,
    fixBranchPrefix: config.fixBranchPrefix,
  };
}
