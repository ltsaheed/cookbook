import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";

import { storeArtifacts } from "../lib/delivery.js";
import { buildDailyArtifacts } from "../lib/pipeline.js";
import { SECTIONS } from "../lib/theme.js";
import { toolEnv } from "../lib/tool-env.js";

const inputSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export default defineTool({
  description: prompt`
    Query the day again and render the Slack text and PNG charts from the computed report.
    Section order, charts, and colours are fixed in code.
    Do not pass numbers, rows, or layout into this tool.
  `,
  inputSchema,
  effect: "idempotent",
  dryRunResult: ({ reportDate }) => ({
    reportDate,
    businessId: "",
    source: "sample" as const,
    reportSha256: "",
    highlights: "",
    charts: SECTIONS.map((section) => ({ section: section.id, fileName: "", bytes: 0 })),
  }),
  async execute({ reportDate }, ctx) {
    const artifacts = await buildDailyArtifacts(reportDate, toolEnv(ctx.session.purpose));
    await storeArtifacts(ctx.host.files, artifacts);
    return {
      reportDate,
      businessId: artifacts.report.businessId,
      source: artifacts.report.source,
      reportSha256: artifacts.reportSha256,
      highlights: artifacts.highlights,
      charts: artifacts.sections.map((section) => ({
        section: section.id,
        fileName: section.fileName,
        bytes: section.png.length,
      })),
    };
  },
});
