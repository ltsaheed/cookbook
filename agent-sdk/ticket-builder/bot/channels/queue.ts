import { defineChannel, POST } from "@grok/agent-sdk/channels";
import { z } from "zod";
import { formatBuildPrompt, parseQueueEvent } from "../lib/parse-event.js";

export default defineChannel({
  routes: [
    POST("/issue", {
      description: "Build an existing Linear issue",
      bodySchema: z.unknown(),
      handler: async (_request, route) => {
        const parsed = parseQueueEvent(route.body);
        if (!parsed.ok) {
          return new Response(null, { status: 400 });
        }

        const issue = parsed.issue;
        route.waitUntil(
          route.send(formatBuildPrompt(issue), {
            continuationToken: issue.issueKey,
            admission: "coalesce",
            title: issue.title === "" ? undefined : issue.title,
          }),
        );

        return new Response(null, { status: 202 });
      },
    }),
  ],
});
