import { join } from "node:path";
import type { ArtifactsApi, HostContext } from "@grok/agent-sdk";
import { designConfig } from "./config.js";
import { createFeedback, type IFeedback } from "./feedback/collect.js";
import { FEEDBACK_KIND } from "./feedback/record.js";
import { readAgentVersion } from "./feedback/version.js";
import { cleanText } from "./untrusted.js";

/** The host services feedback needs. Tool, channel and event contexts all have them. */
export interface IFeedbackContext {
  host: Pick<HostContext, "kv" | "slack">;
  artifacts: ArtifactsApi;
}

const AGENT_NAME = "design-agent";
const PROJECT_DIR = join(import.meta.dirname, "..", "..");

export function openFeedback(ctx: IFeedbackContext): IFeedback {
  return createFeedback({
    agentName: AGENT_NAME,
    agentVersion: () => readAgentVersion(PROJECT_DIR),
    settings: designConfig.feedback,
    kv: ctx.host.kv,
    slack: () => ctx.host.slack.getClient(),
    async save(record) {
      await ctx.artifacts.tag({ kind: FEEDBACK_KIND, key: record.id, data: record });
    },
    clean: cleanText,
    now: () => new Date(),
    log: (event, fields) => console.info(`[design-agent] ${event}`, fields),
  });
}
