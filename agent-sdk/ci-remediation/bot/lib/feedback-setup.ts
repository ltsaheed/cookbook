import { join } from "node:path";
import type { ArtifactsApi, HostContext } from "@grok/agent-sdk";
import { agentConfig } from "./config.js";
import { createFeedback, type IFeedback } from "./feedback/collect.js";
import { FEEDBACK_KIND } from "./feedback/record.js";
import { readAgentVersion } from "./feedback/version.js";
import { cleanUntrusted } from "./redact.js";

/** The agent-specific half of the feedback feature: name, settings, storage and redaction. */

const AGENT_NAME = "ci-remediation";
const PROJECT_DIR = join(import.meta.dirname, "..", "..");

export function openFeedback(ctx: {
  host: Pick<HostContext, "kv" | "slack">;
  artifacts: ArtifactsApi;
}): IFeedback {
  const { kv, slack } = ctx.host;
  return createFeedback({
    agentName: AGENT_NAME,
    agentVersion: () => readAgentVersion(PROJECT_DIR),
    settings: agentConfig.feedback,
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
    clean: (text) => cleanUntrusted(text, { aggressive: true }).text,
    now: () => new Date(),
    log: (event, fields) => console.info(`[ci-remediation] ${event}`, fields ?? {}),
  });
}
