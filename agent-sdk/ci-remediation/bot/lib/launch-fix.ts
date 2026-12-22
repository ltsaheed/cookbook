import { buildCloudFixPrompt, type LaunchFixInput } from "./cloud-fix-prompt.js";
import { effectiveConfigFor } from "./config.js";
import { repoFullName } from "./github.js";
import { matchesBranch } from "./paths.js";
import { shortSha } from "./pr-body.js";
import { cleanUntrusted } from "./redact.js";
import { type Deps, type Refusal, refusal } from "./runtime.js";
import { type CaseRecord, describeFixPr, stackPrs } from "./state.js";

/**
 * Cloud Agent delegation.
 *
 * The Cloud Agent runs in its own isolated Cursor VM with `autoCreatePR: false`
 * and `workOnCurrentBranch: false`: it checks out `record.headSha`, edits code,
 * runs tests/checks locally to verify the fix, commits to its own staging branch,
 * and returns a structured JSON summary.
 */
export async function launchFix(
  deps: Deps,
  record: CaseRecord,
  input: LaunchFixInput,
): Promise<object | Refusal> {
  const repo = repoFullName(record.repo);
  const effective = effectiveConfigFor(deps.config, repo);

  if (record.status === "fixing" && record.cloudAgent !== undefined) {
    return {
      status: "already-launched",
      agentId: record.cloudAgent.id,
      url: record.cloudAgent.url,
      watching: record.cloudAgent.watching,
      message:
        "A Cloud Agent is already running for this attempt. Wait for it to finish, then call finalize_fix.",
    };
  }
  if (record.status === "fix-open") {
    return {
      status: "already-opened",
      pullRequests: stackPrs(record.fix).map(describeFixPr),
      message: "Fix pull request(s) are already open for this attempt. Stop.",
    };
  }
  if (record.status !== "triaging") {
    return refusal(`This failure is already closed (${record.status}). Stop.`);
  }
  if (!effective.enabled) {
    return refusal("This repository is disabled in agent config. Stop.");
  }
  if (effective.mode !== "fix-pr") {
    return refusal(
      "This repository is in comment-only mode, so no fix can be launched. Call report_no_fix with classification diagnosis-only.",
    );
  }

  const failing = await deps.api.getPull(record.pr.number);
  if (
    failing.state !== "open" ||
    failing.headSha !== record.headSha ||
    failing.headRef !== record.pr.headRef
  ) {
    record.status = "superseded";
    await deps.store.save(record);
    return refusal("The pull request changed since this session started. Nothing was launched. Stop.");
  }
  if (matchesBranch(record.pr.headRef, effective.protectedBranches)) {
    return refusal("The pull request branch is protected. Nothing was launched. Stop.");
  }

  const prompt = buildCloudFixPrompt({ record, limits: effective.limits, launch: input });
  const launched = await deps.cloud.launch({
    name: `CI fix ${repo}#${record.pr.number} (${shortSha(record.headSha)} a${record.attempt})`,
    prompt,
    repoUrl: `https://github.com/${repo}`,
    startingRef: record.headSha,
  });

  record.cloudAgent = {
    id: launched.agentId,
    url: launched.url,
    watching: launched.watching,
    triageRootCause: cleanUntrusted(input.rootCause, { aggressive: true }).text.slice(0, 1_500),
    triageEvidence: cleanUntrusted(input.evidence, { aggressive: true }).text.slice(0, 3_000),
    triageOneWayFiles: (input.oneWayFiles ?? []).slice(0, 20),
    launchedAt: deps.now().toISOString(),
  };

  record.status = "fixing";
  await deps.store.save(record);
  deps.log("cloud-agent-launched", {
    pr: record.pr.number,
    agentId: launched.agentId,
    watching: launched.watching,
  });

  return {
    status: "launched",
    simulated: deps.simulated,
    agentId: launched.agentId,
    url: launched.url,
    watching: launched.watching,
    message: launched.watching
      ? "Cloud Agent launched and watched. Stop now; when it stops, the host will wake this session so you can call finalize_fix."
      : "Cloud Agent launched (stop wake unavailable in this environment). Call finalize_fix once it finishes.",
  };
}
