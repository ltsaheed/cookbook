import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { actuate } from "../lib/actuate.js";
import { buildSettings } from "../lib/config.js";
import { openFeedback } from "../lib/feedback-setup.js";
import { trackBuild } from "../lib/track-build.js";
import tracker from "../lib/tracker.js";
import type { LabelChange } from "../lib/types.js";

export default defineTool({
  description:
    "Record a finished or existing pull request. Posts the comment with a plain marker ticket-builder:record:<issue key>, adds the done label, removes the trigger and in-progress labels, and links the pull request on the issue. Skips the post when that marker is already on the issue. If the comment fails, the labels stay as they were. If the link fails, the comment still holds the link.",
  inputSchema: z.object({
    issueKey: z
      .string()
      .describe("Issue key, such as ENG-123. Ignored when this run already names an issue."),
    comment: z
      .string()
      .describe(
        "Final comment: pull request link, repository, base branch, playbook, and a verification summary.",
      ),
    pullRequestUrl: z
      .string()
      .optional()
      .describe("Pull request URL to link on the issue. The comment still includes it."),
  }),
  async execute({ issueKey, comment, pullRequestUrl }, ctx) {
    const change: LabelChange = { action: "record" };
    const result = await actuate({
      change,
      issueKey,
      continuationKey: ctx.session.continuationKey,
      comment,
      pullRequestUrl,
      prefix: buildSettings.labelPrefix,
      mcp: ctx.host.mcp,
      tracker,
      purpose: ctx.session.purpose,
      telemetry: ctx.telemetry,
    });

    await trackBuild({
      feedback: openFeedback(ctx),
      mcp: ctx.host.mcp,
      tracker,
      change,
      result,
      issueKey,
      continuationKey: ctx.session.continuationKey,
      sessionId: ctx.session.id,
      pullRequestUrl,
    });
    return result;
  },
});
