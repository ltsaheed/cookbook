import type { ArtifactsApi, HostContext } from "@grok/agent-sdk";

import { canReceiveSlackEvents, feedbackSettings } from "./config.js";
import { createFeedback, type IFeedback } from "./feedback/collect.js";
import { FEEDBACK_KIND } from "./feedback/record.js";
import { readAgentVersion } from "./feedback/version.js";
import { projectRoot } from "./paths.js";

const AGENT_NAME = "finops-analysis-bot";

/** The feedback feature with this agent's settings, storage and Slack client. */
export function openFeedback(ctx: {
  host: Pick<HostContext, "kv" | "slack">;
  artifacts: ArtifactsApi;
}): IFeedback {
  const { kv, slack } = ctx.host;
  return createFeedback({
    agentName: AGENT_NAME,
    agentVersion: () => readAgentVersion(projectRoot()),
    settings: feedbackSettings,
    canReceiveAnswers: canReceiveSlackEvents(),
    kv: {
      async get(key) {
        return kv?.get(key);
      },
      async put(key, value) {
        if (kv === undefined) {
          throw new Error("host KV is unavailable");
        }
        await kv.put(key, value);
      },
    },
    async slack() {
      if (slack === undefined) {
        throw new Error("host Slack client is unavailable");
      }
      return slack.getClient();
    },
    async save(record) {
      await ctx.artifacts.tag({ kind: FEEDBACK_KIND, key: record.id, data: record });
    },
    now: () => new Date(),
    log: (event, fields) => console.info(`[${AGENT_NAME}] ${event}`, fields ?? {}),
  });
}
