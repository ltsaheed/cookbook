import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { actuate } from "../lib/actuate.js";
import { buildSettings } from "../lib/config.js";
import tracker from "../lib/tracker.js";

export default defineTool({
  description:
    "Record a finished or existing pull request. Posts the comment with a plain marker ticket-builder:record:<issue key>, adds the done label, removes the trigger and in-progress labels, and adds a remote link. Skips the post when that marker is already on the issue. If the comment fails, the labels stay as they were. If the remote link fails, the comment still holds the link.",
  inputSchema: z.object({
    issueKey: z
      .string()
      .describe("Issue key, such as ENG-123. Ignored when this run already names an issue."),
    cloudId: z.string().describe("Jira cloud id from the issue read."),
    comment: z
      .string()
      .describe(
        "Final comment: pull request link, repository, base branch, playbook, and a verification summary.",
      ),
    pullRequestUrl: z
      .string()
      .optional()
      .describe("Pull request URL for the remote link. The comment still includes it."),
  }),
  async execute({ issueKey, cloudId, comment, pullRequestUrl }, ctx) {
    return actuate({
      change: { action: "record" },
      issueKey,
      continuationKey: ctx.session.continuationKey,
      cloudId,
      comment,
      pullRequestUrl,
      prefix: buildSettings.labelPrefix,
      mcp: ctx.host.mcp,
      tracker,
      purpose: ctx.session.purpose,
      telemetry: ctx.telemetry,
    });
  },
});
