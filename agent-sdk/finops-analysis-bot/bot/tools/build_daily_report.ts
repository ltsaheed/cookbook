import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

import { loadConfig } from "../lib/config.js";
import { buildDailyArtifacts } from "../lib/pipeline.js";
import { sections } from "../lib/theme.js";
import { toolEnv } from "../lib/tool-env.js";

const inputSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const fileScope = { scope: { kind: "deployment" as const, partition: "finops" } };

export default defineTool({
  description: prompt`
    Query the day again and render the PDF from the computed report.
    Section order, charts, tables, and colours are fixed in code.
    Do not pass numbers, rows, or layout into this tool.
  `,
  inputSchema,
  effect: "idempotent",
  dryRunResult: ({ reportDate }) => ({
    reportDate,
    businessId: "",
    source: "sample" as const,
    pdfSha256: "",
    pdfBytes: 0,
    highlights: "",
    sectionOrder: sections.map((section) => section.id),
  }),
  async execute({ reportDate }, ctx) {
    const env = toolEnv(ctx.session.purpose);
    const config = loadConfig(env);
    const artifacts = await buildDailyArtifacts(reportDate, env);
    await ctx.host.files.write(`${config.businessId}/${reportDate}.pdf`, artifacts.pdf, fileScope);
    await ctx.host.files.write(`${config.businessId}/${reportDate}.highlights.txt`, artifacts.highlights, fileScope);
    return {
      reportDate,
      businessId: config.businessId,
      source: artifacts.report.source,
      pdfSha256: artifacts.pdfSha256,
      pdfBytes: artifacts.pdf.length,
      highlights: artifacts.highlights,
      sectionOrder: sections.map((section) => section.id),
    };
  },
});
