import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { actuate } from "../lib/actuate.js";
import { buildSettings } from "../lib/config.js";
import tracker from "../lib/tracker.js";

export default defineTool({
  description:
    "Claim the ticket. Adds the in-progress label and removes the trigger label. Does not change status or assignee. Call once after the gates pass.",
  inputSchema: z.object({
    issueKey: z
      .string()
      .describe("Issue key, such as ENG-123. Ignored when this run already names an issue."),
    cloudId: z.string().describe("Jira cloud id from the issue read."),
  }),
  async execute({ issueKey, cloudId }, ctx) {
    return actuate({
      change: { action: "claim" },
      issueKey,
      continuationKey: ctx.session.continuationKey,
      cloudId,
      prefix: buildSettings.labelPrefix,
      mcp: ctx.host.mcp,
      tracker,
      purpose: ctx.session.purpose,
      telemetry: ctx.telemetry,
    });
  },
});
