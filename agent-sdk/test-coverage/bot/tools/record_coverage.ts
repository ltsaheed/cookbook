import { defineTool, type ToolContext } from "@grok/agent-sdk/tools";
import { z } from "zod";

const repo = z.string().min(1).max(200);

const inputSchema = z.discriminatedUnion("verdict", [
  z.object({
    repo,
    verdict: z.literal("skip"),
    reason: z.string().min(1).max(280),
  }),
  z.object({
    repo,
    verdict: z.literal("blocked"),
    reason: z.string().min(1).max(280),
  }),
  z.object({
    repo,
    verdict: z.literal("cover"),
    area: z.string().min(1).max(120),
    reason: z.string().min(1).max(600),
  }),
]);

export type CoverageDecisionInput = z.infer<typeof inputSchema>;

export function recordCoverageDecision(
  input: CoverageDecisionInput,
  ctx: {
    session: Pick<ToolContext["session"], "purpose">;
    telemetry: ToolContext["telemetry"];
  },
) {
  ctx.telemetry.setTraceAttributes({
    "coverage.repo": input.repo,
    "coverage.verdict": input.verdict,
  });
  ctx.telemetry.setMetricAttributes({
    "coverage.verdict": input.verdict,
  });
  ctx.telemetry.setLogAttributes({
    "coverage.repo": input.repo,
    "coverage.verdict": input.verdict,
  });

  if (ctx.session.purpose === "eval") {
    return { recorded: false, reason: "eval", verdict: input.verdict, repo: input.repo };
  }

  return { recorded: true, opened: false, verdict: input.verdict, repo: input.repo };
}

export default defineTool({
  description:
    "Record the coverage decision for one repository. Call once per repository. Does not open a pull request.",
  effect: "read",
  inputSchema,
  async execute(input, ctx) {
    return recordCoverageDecision(input, ctx);
  },
});
