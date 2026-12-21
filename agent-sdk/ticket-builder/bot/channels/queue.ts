import { defineChannel, POST } from "@grok/agent-sdk/channels";
import { z } from "zod";
import { labelPrefix } from "../lib/config.js";
import { formatBuildPrompt, parseBuildEvent } from "../lib/parse-event.js";

export default defineChannel({
  routes: [
    POST("/issue", {
      description: "Build an existing Jira issue",
      bodySchema: z.unknown(),
      handler: async (_request, route) => {
        const parsed = parseBuildEvent(route.body, { label: labelPrefix, requireLabel: false });
        if (!parsed.ok) {
          if ("ignored" in parsed) {
            return new Response(null, { status: 202 });
          }
          return new Response(null, { status: 400 });
        }
        const issue = parsed.issue;
        route.waitUntil(
          route.send(formatBuildPrompt(issue), {
            continuationToken: issue.issueKey,
            admission: "coalesce",
            title: issue.summary === "" ? undefined : issue.summary,
          }),
        );
        return new Response(null, { status: 202 });
      },
    }),
  ],
});
