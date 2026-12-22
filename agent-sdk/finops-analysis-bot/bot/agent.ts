import { defineAgent } from "@grok/agent-sdk";

/**
 * Postgres is raw TCP. Cursor hosting opens raw TCP only for an exact
 * `host:port` entry, and a wildcard host cannot carry a port. Before you
 * deploy against Supabase, add the host and port from
 * FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL here, for example
 * "aws-0-eu-west-2.pooler.supabase.com:5432". Sample data needs no entry.
 */
const SUPABASE_POSTGRES_EGRESS: string[] = [];

/** The report is posted with plain requests to these hosts, so they are listed here. */
const SLACK_UPLOAD_EGRESS = ["slack.com", "files.slack.com"];

export default defineAgent({
  name: "finops-analysis-bot",
  description:
    "Builds a deterministic daily FinOps report from Cursor agent turn and session runs and posts it as a Slack thread with charts.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  hosting: {
    egressDomains: [...SUPABASE_POSTGRES_EGRESS, ...SLACK_UPLOAD_EGRESS],
    secretNames: [
      "FINOPS_ANALYSIS_BOT_SUPABASE_DB_URL",
      "FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN",
      "FINOPS_ANALYSIS_BOT_SLACK_CHANNEL",
      "OTEL_SERVICE_NAME",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_EXPORTER_OTLP_HEADERS",
    ],
  },
});
