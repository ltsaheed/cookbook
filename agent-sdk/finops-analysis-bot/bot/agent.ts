import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  name: "finops-analysis-bot",
  description:
    "Builds a deterministic daily FinOps PDF from Cursor agent turn and session runs and posts it to Slack.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  hosting: {
    egressDomains: ["*.supabase.co", "*.pooler.supabase.com", "slack.com", "files.slack.com"],
    secretNames: [
      "FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL",
      "FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN",
      "FINOPS_ANALYSIS_BOT_SLACK_CHANNEL",
    ],
  },
});
