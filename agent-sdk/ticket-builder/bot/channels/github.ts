import { githubChannel, type GitHubEventContext } from "@grok/agent-sdk/channels/github";
import { watchedRepos, watchesRepo } from "../lib/config.js";
import {
  FEEDBACK_WEBHOOK_EVENTS,
  parseGitHubFeedback,
  parsePullTickets,
} from "../lib/feedback/github-events.js";
import { openFeedback } from "../lib/feedback-setup.js";
import { commentOnPull, commitEmails, viewerLogin } from "../lib/github.js";
import { humanTicketComments } from "../lib/track-build.js";
import tracker from "../lib/tracker.js";

// Feedback only. Every hook returns a task that never calls `send`, so no GitHub event ever starts
// a model turn. `pr-write` is for the comment that asks a pull request author for a Slack contact.
export default githubChannel({
  cursorAccount: { repos: [...watchedRepos], permissions: "pr-write" },
  continuation: "github.none/v2",
  webhookEvents: [...FEEDBACK_WEBHOOK_EVENTS],
  deliverReplies: false,
  progress: { reactions: false },
  onPullRequest: collectFeedback,
  onComment: collectFeedback,
  // Reviews have no hook of their own.
  onEvent: collectFeedback,
});

function collectFeedback(ctx: GitHubEventContext): { task: () => Promise<void> } | null {
  const linked = ctx.eventName === "pull_request" ? parsePullTickets(ctx.payload) : undefined;
  const item = parseGitHubFeedback(ctx.eventName, ctx.payload);
  if ((linked === undefined && item === undefined) || !watchesRepo(ctx.repository.fullName)) {
    return null;
  }

  return {
    task: async () => {
      const feedback = openFeedback(ctx);
      if (linked !== undefined) {
        await feedback.pullLinked(linked.subject, linked.ticketKeys);
      }
      if (item === undefined) {
        return;
      }

      const octokit = await ctx.github.getOctokit();
      const { owner, name: repo } = ctx.repository;
      const pull = { owner, repo, number: item.subject.number };
      await feedback.gitHubItem(item, {
        ownLogin: () => viewerLogin(octokit),
        emails: (login) => commitEmails(octokit, pull, login),
        comment: (body) => commentOnPull(octokit, pull, body),
        ticketComments: (ticketKey) => humanTicketComments(ctx.host.mcp, tracker, ticketKey),
      });
    },
  };
}
