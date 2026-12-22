import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { NO_FIX_CLASSIFICATIONS } from "../lib/pr-body.js";
import { reportNoFix } from "../lib/remediation.js";
import { runTool } from "../lib/scope.js";

export default defineTool({
  description:
    "Post a structured diagnosis comment on the failing pull request and close this attempt without launching a Cloud Agent or opening a fix PR. Use for flaky tests, CI infrastructure errors, external service outages, policy blocks, fixes too large, design decisions, diagnosis-only mode, or uncertain root causes.",
  inputSchema: z.object({
    classification: z
      .enum(NO_FIX_CLASSIFICATIONS)
      .describe("Why no fix PR is being attempted."),
    rootCause: z
      .string()
      .min(10)
      .max(2_000)
      .describe("Clear diagnosis of why CI failed, written in concise Markdown."),
    evidence: z
      .string()
      .min(10)
      .max(3_000)
      .describe("Key failing log lines or diff details supporting the diagnosis."),
    suggestion: z
      .string()
      .max(2_000)
      .optional()
      .describe("Actionable next step for the pull request author."),
  }),
  execute: async (input, ctx) =>
    runTool(ctx, { mutate: true }, (deps, record) => reportNoFix(deps, record, input)),
});
