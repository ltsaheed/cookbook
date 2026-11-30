import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

import { loadSessions } from "../lib/pipeline.js";
import { toolEnv } from "../lib/tool-env.js";

const inputSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export default defineTool({
  description: prompt`
    Run scripts/query-sessions.ts for one UTC day.
    Returns the row count, total, and a hash. It does not return rows.
    Do not recompute costs from this summary.
  `,
  inputSchema,
  effect: "read",
  async execute({ reportDate }, ctx) {
    const loaded = await loadSessions(reportDate, toolEnv(ctx.session.purpose));
    return {
      reportDate: loaded.reportDate,
      businessId: loaded.businessId,
      source: loaded.source,
      rowCount: loaded.rowCount,
      totalCostUsd: loaded.totalCostUsd,
      contentSha256: loaded.contentSha256,
    };
  },
});
