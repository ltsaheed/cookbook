import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { FILE_REFS, readRepoFile } from "../lib/failure-report.js";
import { runTool } from "../lib/scope.js";

export default defineTool({
  description:
    "Read one regular text file from the failing repository at a pinned commit (`head`, `base`, or `previous-fix`) for triage context. Never reads symlinks, submodules, binary files, or credential-shaped paths.",
  inputSchema: z.object({
    path: z.string().min(1).max(300).describe("Repository-relative path, e.g. `src/money.ts`."),
    ref: z
      .enum(FILE_REFS)
      .optional()
      .describe("Pinned commit to read: `head` (default), `base`, or `previous-fix`."),
    startLine: z.number().int().min(1).optional().describe("1-based first line to read."),
    endLine: z.number().int().min(1).optional().describe("1-based last line to read."),
  }),
  execute: async (input, ctx) =>
    runTool(ctx, { mutate: false }, (deps, record) => readRepoFile(deps, record, input)),
});
