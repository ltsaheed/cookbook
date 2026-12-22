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
    "Stop a build. drop removes the trigger label before claim. restore puts the trigger label back and removes in-progress after claim. Posts the comment first, with a plain marker ticket-builder:drop:<issue key> or ticket-builder:restore:<issue key>. Skips the post when that marker is already on the issue. If the comment fails, the labels stay as they were.",
  inputSchema: z.object({
    issueKey: z
      .string()
      .describe("Issue key, such as ENG-123. Ignored when this run already names an issue."),
    mode: z.enum(["drop", "restore"]),
    comment: z
      .string()
      .optional()
      .describe(
        "What is missing, or why this ticket is not buildable. The tool appends the step marker and skips the post when that marker is already on the issue.",
      ),
  }),
  async execute({ issueKey, mode, comment }, ctx) {
    const change: LabelChange = { action: "abort", abort: mode };
    const result = await actuate({
      change,
      issueKey,
      continuationKey: ctx.session.continuationKey,
      comment,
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
    });
    return result;
  },
});
