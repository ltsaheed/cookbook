import { defineArtifacts } from "@grok/agent-sdk/artifacts";
import { FEEDBACK_KIND, feedbackRecordSchema } from "./lib/feedback/record.js";

export default defineArtifacts({
  kinds: {
    [FEEDBACK_KIND]: {
      description: "One score, comment or outcome for a breakdown this agent delivered.",
      schema: feedbackRecordSchema,
    },
  },
  // The model must never read or write feedback.
  agentTool: false,
  // The SDK default of 1,000 would drop the oldest feedback on a self-hosted agent.
  max: 100_000,
});
