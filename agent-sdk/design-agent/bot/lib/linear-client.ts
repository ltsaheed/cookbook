import type { HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";
import { z } from "zod";

export type Ticket = {
  issueKey: string;
  title: string;
  description: string;
  labels: string[];
  url: string | null;
  /** Linear user ID of whoever created the issue. */
  creatorId: string | null;
};

export type LabelEdit = { add: string[]; remove: string[] };

export interface ILinearClient {
  readTicket(issueKey: string): Promise<Ticket>;
  readComments(issueKey: string): Promise<string[]>;
  comment(issueKey: string, body: string): Promise<void>;
  editLabels(issueKey: string, edit: LabelEdit): Promise<void>;
  readUserEmail(userId: string): Promise<string | undefined>;
}

const CONNECTION = "linear";
const MAX_COMMENT_PAGES = 20;

const labelsSchema = z
  .union([
    z.array(z.union([z.string(), z.object({ name: z.string() })])),
    z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  ])
  .transform((value) =>
    (Array.isArray(value) ? value : value.nodes).map((entry) =>
      typeof entry === "string" ? entry : entry.name,
    ),
  );
const issueSchema = z.object({
  title: z.string(),
  description: z.string().nullish(),
  labels: labelsSchema.default([]),
  url: z.string().nullish(),
  createdById: z.string().nullish(),
});
const userSchema = z.object({ email: z.string().nullish() });
const commentsSchema = z.object({
  comments: z.array(z.object({ body: z.string() })),
  hasNextPage: z.boolean().optional(),
  cursor: z.string().nullish(),
});

export function hostLinearClient(mcp: HostMcpRegistry): ILinearClient {
  const call = async (tool: string, args: Record<string, unknown>): Promise<string> => {
    if (!mcp.names().includes(CONNECTION)) {
      throw new Error("Linear is not connected. Connect it in Cursor first.");
    }
    const result = await mcp.callTool(CONNECTION, tool, args);
    const text = resultText(result);
    if (result.isError === true) {
      throw new Error(text === "" ? `Linear's ${tool} failed` : text.slice(0, 600));
    }
    return text;
  };

  return {
    async readTicket(issueKey) {
      const issue = issueSchema.parse(JSON.parse(await call("get_issue", { id: issueKey })));
      return {
        issueKey,
        title: issue.title,
        description: issue.description ?? "",
        labels: issue.labels,
        url: issue.url ?? null,
        creatorId: issue.createdById ?? null,
      };
    },
    async readComments(issueKey) {
      const comments: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
        const text = await call("list_comments", { issueId: issueKey, limit: 250, cursor });
        const read = commentsSchema.parse(JSON.parse(text));
        comments.push(...read.comments.map((entry) => entry.body));
        if (read.hasNextPage !== true || typeof read.cursor !== "string") {
          return comments;
        }
        cursor = read.cursor;
      }
      throw new Error("The issue has too many comments to check for an earlier one");
    },
    async comment(issueKey, body) {
      await call("save_comment", { issueId: issueKey, body });
    },
    async editLabels(issueKey, edit) {
      await call("save_issue", { id: issueKey, addLabels: edit.add, removeLabels: edit.remove });
    },
    async readUserEmail(userId) {
      const user = userSchema.parse(JSON.parse(await call("get_user", { query: userId })));
      return user.email ?? undefined;
    },
  };
}

function resultText(result: HostMcpCallResult): string {
  return result.content
    .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
    .join("\n")
    .trim();
}
