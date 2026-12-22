import { defineHook } from "@grok/agent-sdk/hooks";
import { takeBreakdown } from "../lib/breakdown.js";
import { askAfterTurn } from "../lib/feedback-setup.js";

// The reply is the delivery, so nobody is asked until the turn has completed.
export default defineHook({
  events: {
    "turn.completed": (_event, ctx) => askAfterTurn(ctx),
    async "turn.failed"(_event, ctx) {
      if (ctx.host.kv !== undefined) {
        await takeBreakdown(ctx.host.kv, ctx.session.id);
      }
    },
  },
});
