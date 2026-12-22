import { telemetry } from "@grok/agent-sdk/telemetry";
import { defaultGitHubAuth, githubChannel } from "@grok/agent-sdk/channels/github";
import { defaultBranchIsWatched, watchedBranches } from "../lib/config.js";
import { FEEDBACK_WEBHOOK_EVENTS } from "../lib/feedback/github-events.js";
import { collectFeedback, rememberBuildForFeedback } from "../lib/feedback-setup.js";
import { REPOS, watches } from "../lib/repos.js";
import {
  approvesWrite,
  fixDecision,
  fixPrompt,
  namesTag,
  recordRunTelemetry,
} from "../lib/run.js";
import { startOnce } from "../lib/start-once.js";

export default githubChannel({
  cursorAccount: {
    repos: REPOS,
    permissions: "contents-write",
  },
  continuation: "github.none/v2",
  webhookEvents: ["workflow_run", ...FEEDBACK_WEBHOOK_EVENTS],
  deliverReplies: false,
  progress: { reactions: false },
  onPullRequest: collectFeedback,
  onComment: collectFeedback,
  // Reviews have no hook of their own.
  onEvent: collectFeedback,
  onWorkflowRun: (ctx, run) => {
    const decision = fixDecision(ctx.payload, watches);
    if (
      decision === undefined ||
      decision.buildId !== run.workflowRunId ||
      !defaultBranchIsWatched(decision.defaultBranch, watchedBranches())
    ) {
      return null;
    }

    const repoUrl = `https://github.com/${decision.repo}`;

    return {
      task: async ({ send }) => {
        if (!(await approvesWrite(ctx.github, decision))) {
          return;
        }
        if (await namesTag(ctx.github, decision)) {
          return;
        }

        const { kv } = ctx.host;
        if (kv === undefined) {
          throw new Error("host KV is unavailable, so a repeated event could start a second fix");
        }

        const session = await startOnce(kv, decision, async () => {
          recordRunTelemetry(telemetry, decision);
          await rememberBuildForFeedback(kv, decision);
          return send(fixPrompt(decision), {
            auth: defaultGitHubAuth(ctx),
            title: `Sonar fix ${decision.repo}#${decision.buildId}`,
            cloud: {
              repos: [{ url: repoUrl, startingRef: decision.sha }],
              autoCreatePR: false,
            },
          });
        });
        const { repo, buildId, attempt } = decision;
        const event = session === undefined ? "fix-already-started" : "fix-started";
        console.info(`[sonar-fix] ${event}`, { repo, buildId, attempt });
        await session?.waitForCompletion();
      },
    };
  },
});
