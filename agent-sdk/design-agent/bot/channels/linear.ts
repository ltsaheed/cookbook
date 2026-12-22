import { defineChannel, hmacSignatureAuth, POST } from "@grok/agent-sdk/channels";
import { z } from "zod";
import { designConfig } from "../lib/config.js";
import { formatDesignPrompt, parseLinearWebhook } from "../lib/linear-webhook.js";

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
