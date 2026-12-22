import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  local: {
    sandbox: true,
  },
  cloud: {
    env: { type: "cloud" },
    autoCreatePR: false,
  },
  hosting: {
    // Add your OTLP collector hostname when enabling hosted telemetry
    // (for example, "otlp-gateway-prod-us-east-0.grafana.net").
    egressDomains: [],
    secretNames: [
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_EXPORTER_OTLP_HEADERS",
      "OTEL_SERVICE_NAME",
      "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    ],
  },
});
