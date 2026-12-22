import type { HostMcpRegistry } from "@grok/agent-sdk";
import { z } from "zod";

const CONNECTION = "tracker";
const MAX_CHILDREN = 100;

const siteSchema = z.object({
  id: z.string().min(1),
  url: z.string().regex(/^https:\/\/[^\s|<>]+$/),
});

const userSchema = z.object({
  accountId: z.string().min(1),
  accountType: z.string().optional(),
  emailAddress: z.string().optional(),
});

const commentSchema = z.object({
  id: z.string().min(1),
  author: userSchema.nullish(),
  body: z.unknown(),
  created: z.string(),
});

const issueSchema = z.object({
  key: z.string().min(1),
  fields: z.object({
    summary: z.string().optional(),
    assignee: userSchema.nullish(),
    reporter: userSchema.nullish(),
    comment: z.object({ comments: z.array(commentSchema) }).nullish(),
  }),
});

/** Jira's own API lists issues in `issues`. Some connector versions nest them in `nodes`. */
const issueListSchema = z.union([
  z.object({ issues: z.array(issueSchema) }).transform((page) => page.issues),
  z
    .object({ issues: z.object({ nodes: z.array(issueSchema) }) })
    .transform((page) => page.issues.nodes),
]);

type JiraSite = z.infer<typeof siteSchema>;
type JiraIssue = z.infer<typeof issueSchema>;

export interface IJiraPerson {
  id: string;
  email: string | undefined;
}

export interface IJiraTicket {
  title: string | undefined;
  siteUrl: string;
  assignee: IJiraPerson | undefined;
  reporter: IJiraPerson | undefined;
}

export interface IJiraComment {
  id: string;
  authorId: string;
  text: string;
  createdAt: Date;
}

export interface IJiraActivity {
  children: { key: string; title: string }[];
  /** Comments that people wrote on the ticket. Apps are left out. */
  comments: IJiraComment[];
}

/** What feedback may read from Jira. There is nothing here that writes. */
export interface IJiraReader {
  readTicket(key: string): Promise<IJiraTicket>;
  readActivity(key: string): Promise<IJiraActivity>;
}

type ToolCaller = Pick<HostMcpRegistry, "callTool">;

export function jiraReader(mcp: ToolCaller): IJiraReader {
  return {
    async readTicket(key) {
      const { site, issue } = await findIssue(mcp, key, ["summary", "assignee", "reporter"]);
      return {
        title: issue.fields.summary,
        siteUrl: site.url.replace(/\/+$/, ""),
        assignee: toPerson(issue.fields.assignee),
        reporter: toPerson(issue.fields.reporter),
      };
    },

    async readActivity(key) {
      const { site, issue } = await findIssue(mcp, key, ["comment"]);
      const found = await callJira(mcp, "searchJiraIssuesUsingJql", {
        cloudId: site.id,
        jql: `parent = "${key}"`,
        fields: ["summary"],
        maxResults: MAX_CHILDREN,
      });

      return {
        children: issueListSchema.parse(found).map((child) => ({
          key: child.key,
          title: child.fields.summary ?? "",
        })),
        comments: (issue.fields.comment?.comments ?? []).flatMap(toComment),
      };
    },
  };
}

/** The connection may reach several Jira sites, so try each until one has the ticket. */
async function findIssue(
  mcp: ToolCaller,
  key: string,
  fields: readonly string[],
): Promise<{ site: JiraSite; issue: JiraIssue }> {
  const listed = await callJira(mcp, "getAccessibleAtlassianResources", {});
  const sites = new Map(z.array(siteSchema).parse(listed).map((site) => [site.id, site]));

  let failure: unknown = new Error("the Jira connection reaches no site");
  for (const site of sites.values()) {
    try {
      const found = await callJira(mcp, "getJiraIssue", {
        cloudId: site.id,
        issueIdOrKey: key,
        fields,
      });
      const issue = issueSchema.safeParse(found).data ?? issueListSchema.parse(found)[0];
      if (issue?.key === key) {
        return { site, issue };
      }
      failure = new Error(`Jira did not return ${key}`);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

async function callJira(
  mcp: ToolCaller,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await mcp.callTool(CONNECTION, tool, args);
  const text = result.content
    .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
    .join("");
  if (result.isError === true) {
    throw new Error(`${tool} failed`);
  }
  return JSON.parse(text);
}

function toPerson(user: z.infer<typeof userSchema> | null | undefined): IJiraPerson | undefined {
  if (user === null || user === undefined || user.accountType === "app") {
    return undefined;
  }
  return { id: user.accountId, email: user.emailAddress };
}

function toComment(comment: z.infer<typeof commentSchema>): IJiraComment[] {
  const author = toPerson(comment.author);
  const createdAt = new Date(comment.created);
  if (author === undefined || Number.isNaN(createdAt.getTime())) {
    return [];
  }
  return [{ id: comment.id, authorId: author.id, text: bodyText(comment.body), createdAt }];
}

/** A comment body is plain text, or Atlassian's document format: nested nodes with `text` leaves. */
function bodyText(body: unknown): string {
  if (typeof body === "string") {
    return body;
  }
  if (Array.isArray(body)) {
    return body.map(bodyText).join("");
  }
  if (typeof body !== "object" || body === null) {
    return "";
  }

  if ("text" in body && typeof body.text === "string") {
    return body.text;
  }
  const inner = "content" in body ? bodyText(body.content) : "";
  const endsLine = "type" in body && (body.type === "paragraph" || body.type === "heading");
  return endsLine ? `${inner}\n` : inner;
}
