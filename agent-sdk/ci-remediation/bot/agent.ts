import { defineAgent } from "@grok/agent-sdk";
import { HOSTING_EGRESS_DOMAINS } from "./lib/config.js";

export default defineAgent({
  description:
    "Triages failed pull request CI, delegates verified fixes to Cursor Cloud Agents, and opens code-gated fix pull requests.",
  // Read-only workspace tools so the model can load skills. No local shell,
  // edit, or web tools: fix writing and local verification run inside a Cursor
  // Cloud Agent VM, and PR creation / merging are gated in host code.
  tools: ["read", "grep", "glob", "ls"],
  local: {
    sandbox: true,
  },
  concurrency: {
    maxRunningTurns: 2,
  },
  hosting: {
    egressDomains: [...HOSTING_EGRESS_DOMAINS],
    secretNames: [
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_EXPORTER_OTLP_HEADERS",
      "OTEL_SERVICE_NAME",
      "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    ],
  },
});
