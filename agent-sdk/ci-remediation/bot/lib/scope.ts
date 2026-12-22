import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ArtifactsApi, HostContext, ToolContext, ToolExecuteResult } from "@grok/agent-sdk";
import {
  getCloudAgent,
  launchCloudAgent,
} from "@grok/agent-sdk/extensions/cursor-cloud-agents";
import { agentConfig } from "./config.js";
import { type EvalFixture, openEvalFixture } from "./eval-fixture.js";
import { openFeedback } from "./feedback-setup.js";
import type { RepoRef } from "./github.js";
import { octokitGitHubApi } from "./octokit-api.js";
import {
  type CloudAgentClient,
  type Deps,
  isRefusal,
  loadCase,
  type Refusal,
  refusal,
  type Scope,
  withCase,
} from "./runtime.js";
import {
  attemptToken,
  type CaseRecord,
  CaseStore,
  caseRef,
  parseCaseRef,
} from "./state.js";

/**
 * Resolve session scope for every tool call:
 *   - Live sessions: verified GitHub webhook attributes + live Octokit + Cursor Cloud Agent extension.
 *   - Eval sessions: isolated in-memory fixture loaded from `ci-fixer/eval-fixture.json`.
 */

export const CASE_ATTRIBUTE = "ciFixerCase";
export const ATTEMPT_ATTRIBUTE = "ciFixerAttempt";
export const WEBHOOK_AUTHENTICATOR = "github-webhook";
export const EVAL_FIXTURE_PATH = "ci-fixer/eval-fixture.json";

export function scopeAttributes(record: CaseRecord): Record<string, string> {
  return {
    [CASE_ATTRIBUTE]: caseRef(record.repo, record.pr.number),
    [ATTEMPT_ATTRIBUTE]: attemptToken(record),
  };
}

export function liveCloudClient(ctx: ToolContext): CloudAgentClient {
  return {
    async launch(input) {
      const launched = await launchCloudAgent(ctx, {
        name: input.name,
        prompt: input.prompt,
        cloud: {
          repos: [{ url: input.repoUrl, startingRef: input.startingRef }],
          autoCreatePR: false,
          workOnCurrentBranch: false,
        },
      });
      return {
        agentId: launched.agentId,
        url: launched.url,
        watching: launched.watching,
      };
    },
    async get(agentId) {
      const info = await getCloudAgent(agentId);
      return {
        agentId: info.agentId,
        status: info.status,
        url: info.url,
        ...(info.branch === undefined ? {} : { branch: info.branch }),
        ...(info.result === undefined ? {} : { result: info.result }),
        ...(info.error === undefined ? {} : { error: info.error }),
      };
    },
  };
}

/** Webhook-time deps (no model session, so `cloud` is never called here). */
export function webhookDeps(input: {
  octokit: Parameters<typeof octokitGitHubApi>[0];
  repo: RepoRef;
  kv: ConstructorParameters<typeof CaseStore>[0];
  host: Pick<HostContext, "kv" | "slack">;
  artifacts: ArtifactsApi;
}): Deps {
  return {
    api: octokitGitHubApi(input.octokit, input.repo),
    store: new CaseStore(input.kv),
    config: agentConfig,
    cloud: {
      async launch() {
        throw new Error("cloud.launch cannot be called outside a tool turn");
      },
      async get() {
        throw new Error("cloud.get cannot be called outside a tool turn");
      },
    },
    feedback: openFeedback(input),
    now: () => new Date(),
    log: (event, fields) => console.info(`[ci-remediation] ${event}`, fields ?? {}),
    simulated: false,
  };
}

// Per-eval-session cache so multi-tool eval runs share one FakeGitHub + CaseStore.
const evalScopes = new Map<string, Promise<Scope | Refusal>>();

async function loadEvalScope(ctx: ToolContext): Promise<Scope | Refusal> {
  const key = ctx.session.id;
  let pending = evalScopes.get(key);

  if (pending === undefined) {
    pending = (async () => {
      try {
        const raw = await readFile(join(ctx.workspaceDir, EVAL_FIXTURE_PATH), "utf8");
        const fixture = JSON.parse(raw) as EvalFixture;
        const opened = await openEvalFixture(fixture);
        return {
          deps: opened.deps,
          repo: opened.record.repo,
          prNumber: opened.record.pr.number,
          attempt: attemptToken(opened.record),
        };
      } catch (error) {
        return refusal(
          `Could not load eval fixture: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
    evalScopes.set(key, pending);
  }

  return pending;
}

export async function resolveScope(ctx: ToolContext): Promise<Scope | Refusal> {
  if (ctx.session.purpose === "eval") {
    return loadEvalScope(ctx);
  }
  if (ctx.session.auth?.authenticator !== WEBHOOK_AUTHENTICATOR) {
    return refusal("CI remediation tools only run in sessions opened by a GitHub workflow webhook.");
  }

  const attrs = ctx.session.auth.attributes;
  const parsed = typeof attrs?.[CASE_ATTRIBUTE] === "string"
    ? parseCaseRef(attrs[CASE_ATTRIBUTE])
    : undefined;
  const attempt = typeof attrs?.[ATTEMPT_ATTRIBUTE] === "string" ? attrs[ATTEMPT_ATTRIBUTE] : "";
  if (parsed === undefined || attempt === "") {
    return refusal("This session is missing its CI remediation case binding.");
  }

  const kv = ctx.host.kv;
  if (kv === undefined) {
    return refusal("Host KV storage is unavailable.");
  }
  const github = ctx.host.github;
  if (github === undefined) {
    return refusal("Host GitHub client is unavailable.");
  }

  const octokit = await github.getOctokit();
  const deps: Deps = {
    api: octokitGitHubApi(octokit, parsed.repo),
    store: new CaseStore(kv),
    config: agentConfig,
    cloud: liveCloudClient(ctx),
    feedback: openFeedback(ctx),
    now: () => new Date(),
    log: (event, fields) => console.info(`[ci-remediation] ${event}`, fields ?? {}),
    simulated: false,
  };

  return { deps, repo: parsed.repo, prNumber: parsed.prNumber, attempt };
}

export async function runTool(
  ctx: ToolContext,
  options: { mutate?: boolean },
  task: (deps: Deps, record: CaseRecord) => Promise<object | Refusal>,
): Promise<ToolExecuteResult> {
  const scope = await resolveScope(ctx);
  if (isRefusal(scope)) {
    return scope;
  }

  const result =
    options.mutate === true
      ? await withCase(scope, (record) => task(scope.deps, record))
      : await (async () => {
          const record = await loadCase(scope);
          return isRefusal(record) ? record : task(scope.deps, record);
        })();

  return result as ToolExecuteResult;
}
