import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { trackSlackScreen } from "../lib/ask-for-feedback.js";
import { buildScreen } from "../lib/build-screen.js";
import { openDeps } from "../lib/runtime.js";
import { screenSchema } from "../lib/screen-schema.js";

export default defineTool({
  description:
    "Draw one screen in Figma from brand tokens, text styles and components. Refuses anything that is not in the baseline and lists what to use instead. Drawing a screen name again adds a new version beside the old one.",
  inputSchema: z.object({
    repo: z.string().describe("Configured repository, such as acme/storefront."),
    screen: screenSchema,
  }),
  effect: "idempotent",
  dryRunResult: ({ screen }) => ({ status: "dry_run", name: screen.name }),
  async execute({ repo, screen }, ctx) {
    const deps = openDeps(ctx);
    const result = await buildScreen(deps, repo, screen);
    if (result.status === "drawn" || result.status === "already_drawn") {
      await trackSlackScreen({ kv: deps.kv, session: ctx.session }, screen.name, result);
    }

    ctx.telemetry.setTraceAttributes({ "design.repo": repo, "design.status": result.status });
    ctx.telemetry.setMetricAttributes({ "design.status": result.status });
    return result;
  },
});
