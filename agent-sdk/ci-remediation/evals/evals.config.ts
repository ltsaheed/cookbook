import { defineEvalConfig } from "@grok/agent-sdk/evals";

export default defineEvalConfig({
  // Matches `concurrency.maxRunningTurns` in bot/agent.ts.
  maxConcurrency: 2,
  timeoutMs: 600_000,
});
