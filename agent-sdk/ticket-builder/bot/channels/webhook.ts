import { defineChannel, POST, sharedSecretAuth } from "@grok/agent-sdk/channels";
import { z } from "zod";
import { labelPrefix } from "../lib/config.js";
import { formatBuildPrompt, parseBuildEvent } from "../lib/parse-event.js";

export default defineChannel({
  auth: [sharedSecretAuth({ header: "authorization", secret: "JIRA_WEBHOOK_SECRET" })],
  routes: [
    POST("/", {
      description: "Jira Automation label-added webhook",
      bodySchema: z.unknown(),
      handler: async (_request, route) => {
        const parsed = parseBuildEvent(route.body, { label: labelPrefix, requireLabel: true });
        if (!parsed.ok) {
          return new Response(null, { status: 202 });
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
