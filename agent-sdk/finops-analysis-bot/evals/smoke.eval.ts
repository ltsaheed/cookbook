import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["smoke"],
  description: "The daily report tools run in order. The reply is the highlights string.",
  async test(t) {
    await t.send(
      "Run the daily FinOps report for 2026-11-29. Use the tools in order. Reply with the highlights string only.",
    );
    t.succeeded();
    t.toolOrder(["load_turn_runs", "load_session_runs", "build_daily_report", "post_daily_report"]);
    t.calledTool("post_daily_report");
    t.notCalledTool("echo");
  },
});
