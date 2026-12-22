import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { repoForIssue } from "../lib/config.js";
import { openDeps } from "../lib/runtime.js";
import { cleanText, fenceUntrusted } from "../lib/untrusted.js";
import { boundIssueKey } from "../lib/update-ticket.js";

const MAX_TICKET_CHARS = 20_000;

export default defineTool({
  description:
    "Read a Linear issue that needs a UI design, and find the repository its team belongs to.",
  inputSchema: z.object({ issueKey: z.string().describe("Issue key, such as ACME-42.") }),
  effect: "read",
  async execute({ issueKey }, ctx) {
    const key = boundIssueKey(ctx.session.continuationKey, issueKey);
    const repo = repoForIssue(key);
    if (repo === undefined) {
      return { status: "out_of_scope", message: "No configured repository uses this team." };
    }

    const { linear } = openDeps(ctx);
    const [ticket, comments] = await Promise.all([linear.readTicket(key), linear.readComments(key)]);
    const text = [ticket.title, ticket.description, ...comments.map((body) => `Comment: ${body}`)];
    return {
      status: "ready",
      issueKey: key,
      repo: repo.repo,
      labels: ticket.labels,
      ticket: fenceUntrusted("Linear issue", cleanText(text.join("\n\n"), MAX_TICKET_CHARS)),
    };
  },
});
