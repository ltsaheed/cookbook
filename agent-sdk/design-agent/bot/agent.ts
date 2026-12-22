import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description: "Reads a brand page in Figma and draws new on-brand screens in Figma.",
  // Enough to load skills. The model has no shell, no file edits and no direct Figma access.
  tools: ["read"],
  local: {
    sandbox: true,
  },
  concurrency: {
    maxRunningTurns: 2,
  },
  hosting: {
    // Add your OTLP collector hostname when enabling hosted telemetry
    // (for example, "otlp-gateway-prod-us-east-0.grafana.net").
    egressDomains: [],
    secretNames: [
      "LINEAR_WEBHOOK_SECRET",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_EXPORTER_OTLP_HEADERS",
      "OTEL_SERVICE_NAME",
      "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    ],
  },
});
