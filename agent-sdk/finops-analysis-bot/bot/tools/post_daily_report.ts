import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

import { loadConfig } from "../lib/config.js";
import { buildDailyArtifacts } from "../lib/pipeline.js";
import { postReportToSlack } from "../lib/slack.js";
import { theme } from "../lib/theme.js";
import { toolEnv } from "../lib/tool-env.js";

const inputSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const fileScope = { scope: { kind: "deployment" as const, partition: "finops" } };

type StoredPost = {
  pdfSha256: string;
  highlights: string;
};

export default defineTool({
  description: prompt`
    Recompute the report and post the PDF plus the fixed highlights template.
    The Slack text is the tool result's highlights string.
    Reply with that string and no other characters.
  `,
  inputSchema,
  effect: "idempotent",
  dryRunResult: ({ reportDate }) => ({
    delivered: "dry_run" as const,
    reportDate,
    businessId: "",
    highlights: "",
    pdfSha256: "",
    pdfBytes: 0,
  }),
  async execute({ reportDate }, ctx) {
    const env = toolEnv(ctx.session.purpose);
    const config = loadConfig(env);
    const artifacts = await buildDailyArtifacts(reportDate, env);
    const key = `finops:${config.businessId}:${reportDate}`;
    await ctx.host.files.write(`${config.businessId}/${reportDate}.pdf`, artifacts.pdf, fileScope);
    await ctx.host.files.write(`${config.businessId}/${reportDate}.highlights.txt`, artifacts.highlights, fileScope);
    if (config.delivery === "file") {
      return result("file", reportDate, config.businessId, artifacts.highlights, artifacts.pdfSha256, artifacts.pdf.length);
    }
    const existing = await ctx.host.kv.get(key);
    if (isStored(existing) && existing.pdfSha256 === artifacts.pdfSha256) {
      return result("deduped", reportDate, config.businessId, existing.highlights, artifacts.pdfSha256, artifacts.pdf.length);
    }
    if (!config.slackBotToken || !config.slackChannel) {
      throw new Error("Slack delivery is missing a token or channel.");
    }
    await postReportToSlack({
      token: config.slackBotToken,
      channel: config.slackChannel,
      filename: `${theme.fileStem}-${reportDate}.pdf`,
      title: `${theme.documentTitle} ${reportDate}`,
      pdf: artifacts.pdf,
      comment: artifacts.highlights,
    });
    const stored: StoredPost = { pdfSha256: artifacts.pdfSha256, highlights: artifacts.highlights };
    await ctx.host.kv.put(key, stored);
    return result("slack", reportDate, config.businessId, artifacts.highlights, artifacts.pdfSha256, artifacts.pdf.length);
  },
});

function result(
  delivered: "slack" | "file" | "deduped",
  reportDate: string,
  businessId: string,
  highlights: string,
  pdfSha256: string,
  pdfBytes: number,
) {
  return { delivered, reportDate, businessId, highlights, pdfSha256, pdfBytes };
}

function isStored(value: unknown): value is StoredPost {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.pdfSha256 === "string" && typeof record.highlights === "string";
}
