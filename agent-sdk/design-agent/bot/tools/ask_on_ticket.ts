import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { openDeps } from "../lib/runtime.js";
import { askOnTicket, boundIssueKey } from "../lib/update-ticket.js";

export default defineTool({
  description:
    "Use when a ticket cannot be designed yet. Comments with your question and removes the ui-design-required label, so adding the label again starts a new run.",
  inputSchema: z.object({
    issueKey: z.string().describe("Issue key. Ignored when a ticket started this run."),
    question: z.string().min(1).max(2000).describe("What you need to know, in plain words."),
  }),
  effect: "idempotent",
  dryRunResult: () => ({ status: "dry_run" }),
  async execute({ issueKey, question }, ctx) {
    const key = boundIssueKey(ctx.session.continuationKey, issueKey);
    ctx.telemetry.setTraceAttributes({ "ticket.key": key, "ticket.action": "ask" });
    return askOnTicket(openDeps(ctx), { issueKey: key, question });
  },
});
