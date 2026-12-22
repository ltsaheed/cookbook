import { join } from "node:path";
import type { ArtifactsApi, HostContext } from "@grok/agent-sdk";
import { cleanText } from "./clean-text.js";
import { feedbackSettings } from "./config.js";
import { createFeedback, type IFeedback } from "./feedback/collect.js";
import { FEEDBACK_KIND } from "./feedback/record.js";
import { readAgentVersion } from "./feedback/version.js";

/** The agent-specific half of the feedback feature: name, settings, storage and redaction. */

const AGENT_NAME = "ticket-builder";
const PROJECT_DIR = join(import.meta.dirname, "..", "..");

export function openFeedback(ctx: {
  host: Pick<HostContext, "kv" | "slack">;
  artifacts: ArtifactsApi;
}): IFeedback {
  const { kv, slack } = ctx.host;
  return createFeedback({
    agentName: AGENT_NAME,
    agentVersion: () => readAgentVersion(PROJECT_DIR),
    settings: feedbackSettings,
    kv,
    tracker: "linear",
    slack: () => slack.getClient(),
    async save(record) {
      await ctx.artifacts.tag({ kind: FEEDBACK_KIND, key: record.id, data: record });
    },
    clean: cleanText,
    now: () => new Date(),
    log: (event, fields) => console.info(`[ticket-builder] ${event}`, fields ?? {}),
  });
}
