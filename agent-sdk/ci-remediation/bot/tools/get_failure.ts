import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { buildFailureReport, readJobLogPage } from "../lib/failure-report.js";
import { runTool } from "../lib/scope.js";

export default defineTool({
  description:
    "Read the failing CI run, failed job logs, pull request diff, limits, and any previous attempt for this session. Call with no arguments first. Pass jobId and page (1, 2, ...) to read earlier pages of a failed job's log.",
  inputSchema: z.object({
    jobId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Failed job id from the failure report when paging back through its log."),
    page: z
      .number()
      .int()
      .min(0)
      .max(50)
      .optional()
      .describe("0-based page from the end of the log (0 is the tail already in the report)."),
  }),
  execute: async (input, ctx) =>
    runTool(ctx, { mutate: false }, (deps, record) =>
      input.jobId === undefined
        ? buildFailureReport(deps, record)
        : readJobLogPage(deps, record, { jobId: input.jobId, page: input.page ?? 0 }),
    ),
});
