import { SessionBusyError } from "@grok/agent-sdk";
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

        recordRunTelemetry(telemetry, decision);
        await rememberBuildForFeedback(ctx.host.kv, decision);

        try {
          const session = await send(fixPrompt(decision), {
            auth: defaultGitHubAuth(ctx),
            continuationToken: `workflow-run:${decision.repo}#${decision.buildId}`,
            admission: "coalesce",
            title: `Sonar fix ${decision.repo}#${decision.buildId}`,
            cloud: {
              repos: [{ url: repoUrl, startingRef: decision.sha }],
              autoCreatePR: false,
            },
          });
          await session.waitForCompletion();
        } catch (error) {
          if (error instanceof SessionBusyError) {
            return;
          }
          throw error;
        }
      },
    };
  },
});
