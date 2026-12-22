import { join } from "node:path";
import type { ArtifactsApi, HostContext } from "@grok/agent-sdk";
import type { GitHubEventContext } from "@grok/agent-sdk/channels/github";
import { FEEDBACK } from "./config.js";
import { createFeedback, type IFeedback } from "./feedback/collect.js";
import { type IGitHubFeedback, parseGitHubFeedback } from "./feedback/github-events.js";
import { FEEDBACK_KIND } from "./feedback/record.js";
import { readAgentVersion } from "./feedback/version.js";
import { type IOpenedFix, parseOpenedFix, rememberBuild, trackFix } from "./fix-pr.js";
import { describeFixedIssues } from "./fixed-issues.js";
import { openPulls } from "./github-pulls.js";
import { cleanUntrusted } from "./redact.js";
import { watches } from "./repos.js";
import type { FixRun } from "./run.js";

/** The agent-specific half of the feedback feature: name, settings, storage and GitHub wiring. */

type LogFields = Record<string, string | number | boolean | undefined>;

const AGENT_NAME = "sonar-fix";
const PROJECT_DIR = join(import.meta.dirname, "..", "..");

export function openFeedback(ctx: {
  host: Pick<HostContext, "kv" | "slack">;
  artifacts: ArtifactsApi;
}): IFeedback {
  const { kv, slack } = ctx.host;
  return createFeedback({
    agentName: AGENT_NAME,
    agentVersion: () => readAgentVersion(PROJECT_DIR),
    settings: FEEDBACK,
    kv: {
      async get(key) {
        return kv?.get(key);
      },
      async put(key, value) {
        if (kv === undefined) {
          throw new Error("host KV is unavailable");
        }
        await kv.put(key, value);
      },
    },
    async slack() {
      if (slack === undefined) {
        throw new Error("host Slack client is unavailable");
      }
      return slack.getClient();
    },
    async save(record) {
      await ctx.artifacts.tag({ kind: FEEDBACK_KIND, key: record.id, data: record });
    },
    clean: cleanUntrusted,
    now: () => new Date(),
    log,
  });
}

/** Never throws: a fix must not depend on feedback. */
export async function rememberBuildForFeedback(
  kv: HostContext["kv"],
  run: FixRun,
): Promise<void> {
  if (kv === undefined || !FEEDBACK.enabled) {
    return;
  }
  try {
    await rememberBuild(kv, run);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log("feedback-build-failed", { repo: run.repo, buildId: run.buildId, error: message });
  }
}

/** Handle feedback in host code. The task never calls `send`, so no model turn starts. */
export function collectFeedback(ctx: GitHubEventContext): { task: () => Promise<void> } | null {
  if (!FEEDBACK.enabled || !watches(ctx.repository.fullName)) {
    return null;
  }

  const opened = ctx.eventName === "pull_request" ? parseOpenedFix(ctx.payload) : undefined;
  if (opened !== undefined) {
    return { task: () => trackOpenedFix(ctx, opened) };
  }

  const item = parseGitHubFeedback(ctx.eventName, ctx.payload);
  return item === undefined ? null : { task: () => storeItem(ctx, item) };
}

async function trackOpenedFix(ctx: GitHubEventContext, fix: IOpenedFix): Promise<void> {
  const { kv } = ctx.host;
  if (kv === undefined) {
    log("feedback-track-failed", { error: "host KV is unavailable" });
    return;
  }

  const pulls = openPulls(ctx.github, fix.repo);
  const deps = { kv, pulls, feedback: openFeedback(ctx), settings: FEEDBACK, log };
  const tracked = await trackFix(deps, fix);
  log("feedback-track", { repo: fix.repo, number: fix.number, tracked });
}

async function storeItem(ctx: GitHubEventContext, item: IGitHubFeedback): Promise<void> {
  const { subject } = item;
  if (subject.type !== "pull_request") {
    return;
  }

  const pulls = openPulls(ctx.github, subject.repo);
  await openFeedback(ctx).gitHubItem(item, {
    ownLogin: pulls.ownLogin,
    commits: () => pulls.commits(subject.number),
    emails: pulls.emails,
    comment: (body) => pulls.comment(subject.number, body),
    details: () => describeFixedIssues(ctx.payload),
  });
}

function log(event: string, fields?: LogFields): void {
  console.info(`[sonar-fix] ${event}`, fields ?? {});
}
