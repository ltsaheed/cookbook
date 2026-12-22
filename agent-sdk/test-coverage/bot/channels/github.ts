import { githubChannel, type GitHubEventContext } from "@grok/agent-sdk/channels/github";
import { FEEDBACK_SETTINGS, REPOS, watchesRepo } from "../lib/config.js";
import { FEEDBACK_WEBHOOK_EVENTS, parseGitHubFeedback } from "../lib/feedback/github-events.js";
import { openFeedback } from "../lib/feedback-setup.js";
import { parseOpenedTestsPull, testsPullSource, trackTestsPull } from "../lib/tests-pull.js";

// Feedback only. No handler calls `send`, so no GitHub text ever starts a model turn.
export default githubChannel({
  cursorAccount: {
    repos: REPOS,
    permissions: "read",
  },
  webhookEvents: [...FEEDBACK_WEBHOOK_EVENTS],
  deliverReplies: false,
  progress: { reactions: false },
  onPullRequest: collectFeedback,
  onComment: collectFeedback,
  // Reviews have no hook of their own.
  onEvent: collectFeedback,
});

function collectFeedback(ctx: GitHubEventContext): { task: () => Promise<void> } | null {
  const { owner, name, fullName } = ctx.repository;
  if (!FEEDBACK_SETTINGS.enabled || !watchesRepo(fullName)) {
    return null;
  }

  const opened = parseOpenedTestsPull(ctx.eventName, ctx.payload);
  if (opened !== undefined) {
    return {
      task: async () => {
        const pull = { owner, repo: name, number: opened.number };
        const source = testsPullSource(await ctx.github.getOctokit(), pull);
        await trackTestsPull(openFeedback(ctx), opened, source, FEEDBACK_SETTINGS.ignoredLogins);
      },
    };
  }

  const item = parseGitHubFeedback(ctx.eventName, ctx.payload);
  if (item === undefined || item.subject.type !== "pull_request") {
    return null;
  }
  const pull = { owner, repo: name, number: item.subject.number };
  return {
    task: async () => {
      const source = testsPullSource(await ctx.github.getOctokit(), pull);
      await openFeedback(ctx).gitHubItem(item, source);
    },
  };
}
