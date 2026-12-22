import { githubChannel, type GitHubEventContext } from "@grok/agent-sdk/channels/github";
import { agentConfig, watchesRepo } from "../lib/config.js";
import { FEEDBACK_WEBHOOK_EVENTS, parseGitHubFeedback } from "../lib/feedback/github-events.js";
import { openFeedback } from "../lib/feedback-setup.js";
import { commitEmails } from "../lib/github.js";
import { octokitGitHubApi } from "../lib/octokit-api.js";
import { abandonTurn, handleRunEvent } from "../lib/remediation.js";
import { scopeAttributes, WEBHOOK_AUTHENTICATOR, webhookDeps } from "../lib/scope.js";

// GitHub webhook channel. Eligibility, retry scheduling, and auto-merge all run
// deterministically in host code (`bot/lib/remediation.ts`). `contents-write`
// is required to push `ci-fix/*` branches, open fix PRs, and merge two-way PRs.
export default githubChannel({
  cursorAccount: {
    repos: [...agentConfig.repos],
    permissions: "contents-write",
  },
  // `github.pr/v2` does not admit `workflow_run` events; each attempt runs in
  // its own one-shot session with a unique engine continuation key so the
  // Cloud Agent stop-watch reminder can wake it back up when the VM finishes.
  continuation: "github.none/v2",
  webhookEvents: ["workflow_run", ...FEEDBACK_WEBHOOK_EVENTS],
  deliverReplies: false,
  progress: { reactions: false },
  onPullRequest: collectFeedback,
  onComment: collectFeedback,
  // Reviews have no hook of their own.
  onEvent: collectFeedback,
  onWorkflowRun: (ctx, event) => {
    if (event.action !== "completed") {
      return null;
    }
    if (!watchesRepo(agentConfig, ctx.repository.fullName)) {
      return null;
    }

    return {
      task: async ({ send }) => {
        const kv = ctx.host.kv;
        if (kv === undefined) {
          console.error("[ci-remediation] host KV is unavailable; ignoring workflow_run");
          return;
        }

        const octokit = await ctx.github.getOctokit();
        const deps = webhookDeps({
          octokit,
          repo: { owner: ctx.repository.owner, name: ctx.repository.name },
          kv,
          host: ctx.host,
          artifacts: ctx.artifacts,
        });
        const outcome = await handleRunEvent(deps, event.workflowRunId);
        if (outcome.kind !== "turn") {
          return;
        }

        try {
          await send(outcome.message, {
            title: outcome.title,
            auth: {
              principalId: `ci-remediation:${ctx.repository.fullName}#${outcome.record.pr.number}`,
              principalType: "service",
              authenticator: WEBHOOK_AUTHENTICATOR,
              attributes: scopeAttributes(outcome.record),
            },
          });
        } catch (error) {
          await abandonTurn(deps, outcome.record);
          throw error;
        }
      },
    };
  },
});

/** Handle feedback in host code. The task never calls `send`, so no model turn starts. */
function collectFeedback(ctx: GitHubEventContext): { task: () => Promise<void> } | null {
  const item = parseGitHubFeedback(ctx.eventName, ctx.payload);
  if (item === undefined || !watchesRepo(agentConfig, ctx.repository.fullName)) {
    return null;
  }
  return {
    task: async () => {
      const repo = { owner: ctx.repository.owner, name: ctx.repository.name };
      const api = octokitGitHubApi(await ctx.github.getOctokit(), repo);
      const { subject } = item;
      await openFeedback(ctx).gitHubItem(item, {
        ownLogin: () => api.getViewerLogin(),
        commits: async () =>
          subject.type === "pull_request" ? api.listPullCommits(subject.number) : [],
        emails: (pullNumber, login) => commitEmails(api, pullNumber, login),
        comment: async (body) => {
          if (subject.type === "pull_request") {
            await api.createComment(subject.number, body);
          }
        },
      });
    },
  };
}
