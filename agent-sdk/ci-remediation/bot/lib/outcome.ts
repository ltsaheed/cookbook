import { effectiveConfigFor } from "./config.js";
import { repoFullName } from "./github.js";
import { shortSha } from "./pr-body.js";
import type { Deps } from "./runtime.js";
import type { CaseRecord } from "./state.js";

export type Outcome =
  | { kind: "ignored"; reason: string }
  | { kind: "done"; action: string }
  | { kind: "turn"; record: CaseRecord; title: string; message: string };

export function ignored(reason: string): Outcome {
  return { kind: "ignored", reason };
}

export function turnMessage(record: CaseRecord, mode: string, maxRetries: number): string {
  const maxAttempts = maxRetries + 1;
  const lines = [
    `CI failed on pull request #${record.pr.number} in ${repoFullName(record.repo)}.`,
    "",
    `- Failing commit: ${record.headSha}`,
    `- Attempt: ${record.attempt} of ${maxAttempts}`,
    `- Mode: ${mode}`,
  ];

  if (record.previousFix !== undefined) {
    const prs = record.previousFix.prs.map((n) => `#${n}`).join(", ");
    lines.push(
      `- Previous attempt (${prs}) failed its own CI. Read its failure output before launching a new fix.`,
    );
  }

  lines.push(
    "",
    "Call `get_failure` first. Then either call `launch_fix` to delegate a verified fix to a Cursor Cloud Agent, or call `report_no_fix` if no fix should be attempted.",
  );

  return lines.join("\n");
}

export function turnOutcome(deps: Deps, record: CaseRecord): Outcome {
  const effective = effectiveConfigFor(deps.config, repoFullName(record.repo));
  return {
    kind: "turn",
    record,
    title: `CI remediation ${repoFullName(record.repo)}#${record.pr.number} (${shortSha(record.headSha)} a${record.attempt})`,
    message: turnMessage(record, effective.mode, effective.limits.maxRetries),
  };
}
