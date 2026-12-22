import { defineChannel, hmacSignatureAuth, POST } from "@grok/agent-sdk/channels";
import { z } from "zod";
import { designConfig } from "../lib/config.js";
import { saveLabeller } from "../lib/design-requests.js";
import { openFeedback } from "../lib/feedback-setup.js";
import { formatDesignPrompt, parseLinearWebhook } from "../lib/linear-webhook.js";
import { isOwnComment } from "../lib/update-ticket.js";

export default defineChannel({
  auth: [hmacSignatureAuth({ header: "linear-signature", secret: "LINEAR_WEBHOOK_SECRET" })],
  routes: [
    POST("/", {
      description: "Linear issue webhook",
      bodySchema: z.unknown(),
      handler: async (_request, route) => {
        const parsed = parseLinearWebhook(route.body, {
          label: designConfig.labels.required,
          teams: designConfig.repos.flatMap((repo) => repo.linearTeams),
          nowMs: Date.now(),
        });
        if (!parsed.ok) {
          // Linear retries anything other than a 200.
          return new Response(null, { status: parsed.reason === "stale" ? 401 : 200 });
        }

        if (parsed.kind === "comment") {
          if (!isOwnComment(parsed.comment.body)) {
            await openFeedback(route).ticketComment(parsed.comment);
          }
          return new Response(null, { status: 200 });
        }

        await saveLabeller(route.host.kv, parsed.issueKey, parsed.labelledBy);
        route.waitUntil(
          route.send(formatDesignPrompt(parsed.issueKey), {
            continuationToken: parsed.issueKey,
            admission: "coalesce",
            title: `UI design for ${parsed.issueKey}`,
          }),
        );

        return new Response(null, { status: 200 });
      },
    }),
  ],
});
