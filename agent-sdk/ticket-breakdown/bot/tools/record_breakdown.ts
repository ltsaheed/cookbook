import { defineTool } from "@grok/agent-sdk/tools";
import { breakdownSchema, recordBreakdown } from "../lib/breakdown.js";

export default defineTool({
  description:
    "Record the finished breakdown so that a person can be asked how good it is. Call it once, " +
    "just before the final reply. Do not call it when you stopped without proposing children. It " +
    "changes nothing in Jira.",
  inputSchema: breakdownSchema,
  effect: "idempotent",
  dryRunResult: { recorded: false },
  async execute(breakdown, ctx) {
    const { kv } = ctx.host;
    if (kv === undefined || ctx.session.purpose === "eval") {
      return { recorded: false };
    }
    await recordBreakdown(kv, ctx.session.id, breakdown);
    return { recorded: true };
  },
});
