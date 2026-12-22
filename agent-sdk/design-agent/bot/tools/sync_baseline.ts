import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { openDeps } from "../lib/runtime.js";
import { syncBaseline } from "../lib/sync-baseline.js";

export default defineTool({
  description:
    "Read the repository's brand page in Figma and save it as the brand baseline: tokens, fonts and components. Call it at the start of every design. It changes nothing in Figma.",
  inputSchema: z.object({
    repo: z.string().describe("Configured repository, such as acme/storefront."),
  }),
  effect: "idempotent",
  dryRunResult: () => ({ status: "dry_run" }),
  async execute({ repo }, ctx) {
    ctx.telemetry.setTraceAttributes({ "design.repo": repo });
    return syncBaseline(openDeps(ctx), repo);
  },
});
