import { defineChannel, POST } from "@grok/agent-sdk/channels";
import { z } from "zod";
import { collectCoverage, runFromTarget, startRun } from "../lib/collect.js";

export default defineChannel({
  routes: [
    POST("/run", {
      description: "Collect merged pull requests, then record a coverage proposal",
      bodySchema: z.object({}),
      handler: async (_req, route) => {
        route.waitUntil(
          collectCoverage(route.host).then((run) => startRun(route.send, run, route.auth)),
        );
        return new Response(null, { status: 202 });
      },
    }),
  ],
  receive: async (input, { send }) => {
    const run = runFromTarget(input.target);
    if (run === undefined) {
      throw new Error("coverage receive needs a collected run");
    }
    return startRun(send, run, input.auth);
  },
});
