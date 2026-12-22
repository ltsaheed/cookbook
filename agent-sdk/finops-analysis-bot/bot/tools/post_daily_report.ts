import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";

import { deliverDailyReport } from "../lib/delivery.js";
import { openFeedback } from "../lib/feedback-setup.js";
import { toolEnv } from "../lib/tool-env.js";

const inputSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export default defineTool({
  description: prompt`
    Recompute the report, post the parent Slack message, and reply in its thread with one PNG chart per section.
    A report that is already posted is not posted again.
    The parent message is the tool result's highlights string.
    Reply with that string and no other characters.
  `,
  inputSchema,
  effect: "idempotent",
  dryRunResult: ({ reportDate }) => ({
    delivered: "dry_run" as const,
    reportDate,
    businessId: "",
    highlights: "",
    reportSha256: "",
    threadTs: null,
    chartCount: 0,
  }),
  async execute({ reportDate }, ctx) {
    return deliverDailyReport({
      reportDate,
      env: toolEnv(ctx.session.purpose),
      files: ctx.host.files,
      kv: ctx.host.kv,
      onDelivered: (posted) =>
        openFeedback(ctx).reportDelivered({
          ...posted,
          runId: ctx.session.id,
          auth: ctx.session.auth ?? null,
        }),
    });
  },
});
