import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { finalizeFix } from "../lib/finalize-fix.js";
import { runTool } from "../lib/scope.js";

export default defineTool({
  description:
    "Inspect the finished Cursor Cloud Agent's result and branch diff, enforce all path/content/size/door gates deterministically in code, split mixed two-way and one-way changes into stacked PRs when needed, and open the fix PR(s) targeting the failing PR branch. Call this when woken by `[cloud agent stopped]`.",
  inputSchema: z.object({
    oneWayFiles: z
      .array(z.string().min(1).max(300))
      .max(20)
      .optional()
      .describe(
        "Optional extra paths to escalate to one-way door (can only make the gate stricter, never looser).",
      ),
  }),
  execute: async (input, ctx) =>
    runTool(ctx, { mutate: true }, (deps, record) => finalizeFix(deps, record, input)),
});
