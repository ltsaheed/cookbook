import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { launchFix } from "../lib/launch-fix.js";
import { runTool } from "../lib/scope.js";

export default defineTool({
  description:
    "Delegate writing and locally verifying a minimal fix to a Cursor Cloud Agent VM pinned to the failing commit. The Cloud Agent runs tests in isolation and commits to its own branch (never opening a PR). Once launched, stop; host code wakes this session when the Cloud Agent stops so you can call `finalize_fix`.",
  inputSchema: z.object({
    rootCause: z
      .string()
      .min(10)
      .max(1_500)
      .describe("Concise explanation of why CI failed, grounded in the logs and diff."),
    evidence: z
      .string()
      .min(10)
      .max(3_000)
      .describe("Key failing log lines and file/line references proving the root cause."),
    instructions: z
      .string()
      .min(10)
      .max(3_000)
      .describe(
        "Clear, minimal fix brief for the Cloud Agent: which files/behavior to repair and what NOT to touch.",
      ),
    verificationCommand: z
      .string()
      .min(2)
      .max(300)
      .optional()
      .describe("Targeted test, typecheck, or lint command the Cloud Agent should run to verify the fix."),
    oneWayFiles: z
      .array(z.string().min(1).max(300))
      .max(20)
      .optional()
      .describe(
        "Repository-relative paths that must require human review (one-way door) even if host rules would call them two-way.",
      ),
  }),
  execute: async (input, ctx) =>
    runTool(ctx, { mutate: true }, (deps, record) => launchFix(deps, record, input)),
});
