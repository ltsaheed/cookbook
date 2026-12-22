import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { openDeps } from "../lib/runtime.js";
import { boundIssueKey, recordDesign } from "../lib/update-ticket.js";

export default defineTool({
  description:
    "Finish a ticket's design. Comments with links to the drawn screens and the tokens they use, then swaps the ui-design-required label for ui-design-ready. Repeating it does not repeat the comment.",
  inputSchema: z.object({
    issueKey: z.string().describe("Issue key. Ignored when a ticket started this run."),
    screens: z.array(z.string()).min(1).max(20).describe("Screen names as given to build_ui."),
    summary: z
      .string()
      .min(1)
      .max(2000)
      .describe("What the screens cover, what you assumed and what is still open."),
  }),
  effect: "idempotent",
  dryRunResult: () => ({ status: "dry_run" }),
  async execute({ issueKey, screens, summary }, ctx) {
    const key = boundIssueKey(ctx.session.continuationKey, issueKey);
    ctx.telemetry.setTraceAttributes({ "ticket.key": key, "ticket.action": "record" });
    return recordDesign(openDeps(ctx), { issueKey: key, screens, summary });
  },
});
