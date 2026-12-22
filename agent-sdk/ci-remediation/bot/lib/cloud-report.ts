import { z } from "zod";
import { NO_FIX_CLASSIFICATIONS } from "./pr-body.js";

const fixedReportSchema = z.object({
  status: z.literal("fixed"),
  rootCause: z.string().min(5).max(2_000),
  summary: z.string().min(5).max(2_000),
  verification: z.string().max(1_500).optional(),
  blastRadius: z
    .string()
    .regex(/^[A-Za-z][A-Za-z-]{1,29}$/)
    .catch("module"),
  ramifications: z.string().max(1_000).optional(),
  oneWayFiles: z.array(z.string().min(1).max(300)).max(20).optional(),
});

const noFixReportSchema = z.object({
  status: z.literal("no-fix"),
  classification: z.enum(NO_FIX_CLASSIFICATIONS).catch("unknown"),
  rootCause: z.string().min(5).max(2_000),
  evidence: z.string().max(3_000).optional(),
  suggestion: z.string().max(2_000).optional(),
});

const cloudReportSchema = z.discriminatedUnion("status", [fixedReportSchema, noFixReportSchema]);

export type CloudReport = z.infer<typeof cloudReportSchema>;

export function parseCloudReport(text: string | undefined): CloudReport | undefined {
  if (text === undefined || text.trim() === "") {
    return undefined;
  }
  const candidates: string[] = [];
  for (const match of text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)) {
    if (match[1] !== undefined) {
      candidates.push(match[1].trim());
    }
  }
  candidates.push(text.trim());

  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const raw = candidates[index];
    if (raw === undefined) {
      continue;
    }
    try {
      const parsed = cloudReportSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        return parsed.data;
      }
    } catch {
      // Try next candidate block.
    }
  }
  return undefined;
}
