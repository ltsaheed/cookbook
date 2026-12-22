import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ArtifactsApi, AuthContext, HookContext, HostContext } from "@grok/agent-sdk";
import { takeBreakdown } from "./breakdown.js";
import { agentConfig } from "./config.js";
import { createFeedback, type IFeedback } from "./feedback/collect.js";
import type { IAskCandidate } from "./feedback/person.js";
import { FEEDBACK_KIND } from "./feedback/record.js";
import { readAgentVersion } from "./feedback/version.js";
import { jiraReader } from "./jira.js";
import { cleanUntrusted } from "./redact.js";

const AGENT_NAME = "ticket-breakdown";
const PROJECT_DIR = join(import.meta.dirname, "..", "..");
/** A slow hook holds back later hooks of the same session. */
const HOOK_TIMEOUT_MS = 30_000;

export function openFeedback(ctx: {
  host: Pick<HostContext, "kv" | "mcp" | "slack">;
  artifacts: ArtifactsApi;
}): IFeedback {
  const { kv, mcp, slack } = ctx.host;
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
    jira: jiraReader(mcp),
    slack: () => slack.getClient(),
    async save(record) {
      await ctx.artifacts.tag({ kind: FEEDBACK_KIND, key: record.id, data: record });
    },
    clean: cleanUntrusted,
    now: () => new Date(),
    log: (event, fields) => console.info(`[${AGENT_NAME}] ${event}`, fields ?? {}),
  });
}

/** Ask about the breakdown that this turn recorded. Does nothing when it recorded none. */
export async function askAfterTurn(
  ctx: Pick<HookContext, "session" | "host" | "artifacts">,
): Promise<void> {
  const { kv } = ctx.host;
  const breakdown = kv && (await takeBreakdown(kv, ctx.session.id));
  if (breakdown === undefined) {
    return;
  }

  const asked = openFeedback(ctx).breakdownDelivered({
    sessionId: ctx.session.id,
    requester: requesterOf(ctx.session.auth),
    breakdown,
  });
  await Promise.race([asked, delay(HOOK_TIMEOUT_MS, undefined, { ref: false })]);
}

export function requesterOf(auth: AuthContext | null): IAskCandidate | undefined {
  if (auth === null) {
    return undefined;
  }
  const id = auth.principalId;
  return { id, email: id.includes("@") ? id : undefined };
}
