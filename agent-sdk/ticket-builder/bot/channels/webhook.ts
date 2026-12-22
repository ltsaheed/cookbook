import { defineChannel, hmacSignatureAuth, POST } from "@grok/agent-sdk/channels";
import { z } from "zod";
import { labelPrefix } from "../lib/config.js";
import { formatBuildPrompt, parseLinearWebhook } from "../lib/parse-event.js";

export default defineChannel({
  auth: [hmacSignatureAuth({ header: "linear-signature", secret: "LINEAR_WEBHOOK_SECRET" })],
  routes: [
    POST("/", {
      description: "Linear issue webhook",
      bodySchema: z.unknown(),
      handler: async (_request, route) => {
        const parsed = parseLinearWebhook(route.body, { label: labelPrefix, nowMs: Date.now() });
        if (!parsed.ok) {
          // Linear retries anything other than a 200.
          return new Response(null, { status: parsed.reason === "stale" ? 401 : 200 });
        }

        const issue = parsed.issue;
        route.waitUntil(
          route.send(formatBuildPrompt(issue), {
            continuationToken: issue.issueKey,
            admission: "coalesce",
            title: issue.title === "" ? undefined : issue.title,
          }),
        );

        return new Response(null, { status: 200 });
      },
    }),
  ],
});
