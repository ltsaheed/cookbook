import type { ClassifiedFile, Door, Violation } from "./door-policy.js";
import type { RepoRef } from "./github.js";
import { codeBlock, inlineCode, plainInline, sanitizeMarkdown } from "./redact.js";
import type { StackShape } from "./split-stack.js";

export const MARKER = "<!-- ci-remediator -->";

const SUMMARY_CHARS = 2_000;
const ROOT_CAUSE_CHARS = 2_000;
const EVIDENCE_CHARS = 3_000;
const VERIFICATION_CHARS = 1_500;
const RAMIFICATIONS_CHARS = 1_000;
const SUGGESTION_CHARS = 2_000;

export type FixNarrative = {
  summary: string;
  rootCause: string;
  evidence: string;
  verification?: string;
  blastRadius: string;
  ramifications?: string;
};

export type FailedRunRef = { id: number; name: string };

export function shortSha(sha: string): string {
  return sha.slice(0, 8);
}

export function runUrl(repo: RepoRef, runId: number): string {
  return `https://github.com/${repo.owner}/${repo.name}/actions/runs/${runId}`;
}

function workflowNames(runs: readonly FailedRunRef[]): string {
  const names = [...new Set(runs.map((run) => plainInline(run.name, 60)))];
  return names.slice(0, 3).join(", ") + (names.length > 3 ? ", and more" : "");
}

export function fixTitle(input: {
  door: Door;
  failedRuns: readonly FailedRunRef[];
  prNumber: number;
}): string {
  return `fix(ci): repair ${workflowNames(input.failedRuns)} for #${input.prNumber} [${input.door}]`;
}

export function commitMessage(input: {
  door: Door;
  failedRuns: readonly FailedRunRef[];
  prNumber: number;
  headSha: string;
  attempt: number;
}): string {
  return [
    `fix(ci): repair ${workflowNames(input.failedRuns)} for #${input.prNumber} (${input.door})`,
    "",
    `Automated CI fix for ${shortSha(input.headSha)}, attempt ${input.attempt}.`,
    "Verified by a Cursor Cloud Agent and checked by code gates before opening.",
  ].join("\n");
}

type SectionName = "after" | "stack";

function section(name: SectionName, content: string): string {
  return `<!-- ci-remediator:${name} -->${content}<!-- /ci-remediator:${name} -->`;
}

export function setSection(body: string, name: SectionName, content: string): string {
  const open = `<!-- ci-remediator:${name} -->`;
  const close = `<!-- /ci-remediator:${name} -->`;
  const start = body.indexOf(open);
  const end = body.indexOf(close, start + open.length);
  if (start < 0 || end < 0) {
    return body;
  }
  return `${body.slice(0, start)}${section(name, content)}${body.slice(end + close.length)}`;
}

export type AfterState =
  | { kind: "pending" }
  | { kind: "green"; sha: string }
  | { kind: "red"; sha: string };

export function afterEvidence(state: AfterState): string {
  switch (state.kind) {
    case "pending":
      return "Pending. CI has not finished on this pull request.";
    case "green":
      return `CI passed on \`${shortSha(state.sha)}\`, including the workflow that failed before.`;
    case "red":
      return `CI failed on \`${shortSha(state.sha)}\`. This fix does not repair the failure as it stands.`;
    default: {
      const unreachable: never = state;
      throw new Error(`unhandled after state: ${JSON.stringify(unreachable)}`);
    }
  }
}

export function stackNote(input: {
  shape: StackShape;
  door: Door;
  failingPr: { number: number; headRef: string };
  twoWayNumber?: number;
  oneWayNumber?: number;
}): string {
  const target = inlineCode(input.failingPr.headRef);
  switch (input.shape) {
    case "two-way-only":
    case "one-way-only":
      return `This pull request targets ${target}, the branch of #${input.failingPr.number}.`;
    case "stacked": {
      const twoWay = input.twoWayNumber === undefined ? "the two-way pull request" : `#${input.twoWayNumber}`;
      const oneWay = input.oneWayNumber === undefined ? "a one-way pull request" : `#${input.oneWayNumber}`;
      return input.door === "two-way"
        ? `Part 1 of 2. Targets ${target} (#${input.failingPr.number}). ${oneWay} is stacked on top and holds the changes that need human review.`
        : `Part 2 of 2. Stacked on ${twoWay}. Once ${twoWay} merges, this pull request is retargeted to ${target}. Merge in order.`;
    }
    default: {
      const unreachable: never = input.shape;
      throw new Error(`unhandled stack shape: ${String(unreachable)}`);
    }
  }
}

export function stackNoteAfterMerge(input: {
  failingPr: { number: number; headRef: string };
  twoWayNumber: number;
}): string {
  return `Part 2 of 2. Part 1 (#${input.twoWayNumber}) has merged, so this pull request now targets ${inlineCode(input.failingPr.headRef)} (#${input.failingPr.number}).`;
}

function describeFile(file: ClassifiedFile): string {
  return `| ${inlineCode(file.path)} | ${file.status}, +${file.additions} -${file.deletions} | ${file.door} |`;
}

function doorParagraph(input: {
  door: Door;
  files: readonly ClassifiedFile[];
  autoMergeEnabled: boolean;
  target: string;
}): string[] {
  if (input.door === "two-way") {
    return [
      input.autoMergeEnabled
        ? `Small and easy to revert. Auto-merges into ${input.target} once CI on this pull request is green.`
        : `Small and easy to revert. Auto-merge is off, so a human merges it once CI is green.`,
    ];
  }
  const reasons = input.files
    .filter((file) => file.reasons.length > 0)
    .flatMap((file) =>
      file.reasons.map((reason) => `- ${inlineCode(file.path)}: ${inlineCode(reason, 200)}`),
    );
  return ["A human must review and merge this pull request. It never auto-merges.", "", ...reasons];
}

function safeAgentLink(url: string | undefined): string | undefined {
  if (url === undefined) {
    return undefined;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function fixBody(input: {
  repo: RepoRef;
  failingPr: { number: number; headRef: string };
  headSha: string;
  failedRuns: readonly FailedRunRef[];
  attempt: number;
  door: Door;
  files: readonly ClassifiedFile[];
  narrative: FixNarrative;
  cloudAgentUrl?: string;
  autoMergeEnabled: boolean;
  shape: StackShape;
  twoWayNumber?: number;
  oneWayNumber?: number;
}): string {
  const target = inlineCode(input.failingPr.headRef);
  const runs = input.failedRuns
    .slice(0, 5)
    .map((run) => `[${plainInline(run.name, 60)}](${runUrl(input.repo, run.id)})`)
    .join(", ");
  const agentLink = safeAgentLink(input.cloudAgentUrl);

  const lines = [
    MARKER,
    `Automated CI fix for #${input.failingPr.number} built on \`${shortSha(input.headSha)}\` (attempt ${input.attempt})${agentLink ? ` by [Cursor Cloud Agent](${agentLink})` : ""}. Every changed path and line passed the safety and door gates in code before this PR was opened.`,
    "",
    "## Summary",
    "",
    sanitizeMarkdown(input.narrative.summary, SUMMARY_CHARS),
    "",
    "| File | Change | Door |",
    "| --- | --- | --- |",
    ...input.files.map(describeFile),
    "",
    "## Evidence",
    "",
    `**Before:** ${runs} failed on \`${shortSha(input.headSha)}\`.`,
    "",
    sanitizeMarkdown(input.narrative.rootCause, ROOT_CAUSE_CHARS),
    "",
    codeBlock(input.narrative.evidence, EVIDENCE_CHARS),
  ];

  if (input.narrative.verification !== undefined && input.narrative.verification.trim() !== "") {
    lines.push(
      "",
      "**Local verification (Cloud Agent VM):**",
      "",
      sanitizeMarkdown(input.narrative.verification, VERIFICATION_CHARS),
    );
  }

  lines.push(
    "",
    `**After (PR CI):** ${section("after", afterEvidence({ kind: "pending" }))}`,
    "",
    "## Merge Danger",
    "",
    `**Door:** ${input.door}`,
    "",
    ...doorParagraph({
      door: input.door,
      files: input.files,
      autoMergeEnabled: input.autoMergeEnabled,
      target,
    }),
    "",
    `**Blast Radius:** ${plainInline(input.narrative.blastRadius, 30)}`,
  );

  if (input.narrative.ramifications !== undefined && input.narrative.ramifications.trim() !== "") {
    lines.push("", sanitizeMarkdown(input.narrative.ramifications, RAMIFICATIONS_CHARS));
  }

  lines.push(
    "",
    "## Stack",
    "",
    section(
      "stack",
      stackNote({
        shape: input.shape,
        door: input.door,
        failingPr: input.failingPr,
        twoWayNumber: input.twoWayNumber,
        oneWayNumber: input.oneWayNumber,
      }),
    ),
  );
  return lines.join("\n");
}

function comment(lines: string[]): string {
  return [MARKER, "**CI remediation**", "", ...lines].join("\n");
}

export type OpenedPr = { number: number; door: Door };

export function fixOpenedComment(input: {
  headSha: string;
  attempt: number;
  prs: readonly OpenedPr[];
  autoMergeEnabled: boolean;
  cloudAgentUrl?: string;
}): string {
  const agentLink = safeAgentLink(input.cloudAgentUrl);
  const lines = input.prs.map((pr) =>
    pr.door === "two-way"
      ? input.autoMergeEnabled
        ? `- #${pr.number} (two-way door): auto-merges into this branch once its own CI is green.`
        : `- #${pr.number} (two-way door): ready for you to merge once its own CI is green.`
      : `- #${pr.number} (one-way door): needs your review. It never auto-merges.`,
  );
  return comment([
    `CI failed on \`${shortSha(input.headSha)}\`. A verified fix is open (attempt ${input.attempt}${agentLink ? `, [Cloud Agent run](${agentLink})` : ""}):`,
    "",
    ...lines,
  ]);
}

export const NO_FIX_CLASSIFICATIONS = [
  "flaky-test",
  "infrastructure",
  "external-service",
  "needs-design-decision",
  "fix-too-large",
  "blocked-by-policy",
  "diagnosis-only",
  "unknown",
] as const;

export type NoFixClassification = (typeof NO_FIX_CLASSIFICATIONS)[number];

const CLASSIFICATION_TEXT: Record<NoFixClassification, string> = {
  "flaky-test": "The failure looks flaky and does not follow from the changes in this pull request.",
  infrastructure: "The failure comes from CI infrastructure rather than repository code.",
  "external-service": "The failure comes from an external service outside this repository.",
  "needs-design-decision": "A fix requires a decision from a person.",
  "fix-too-large": "A complete fix is larger than the configured size limits.",
  "blocked-by-policy": "A complete fix touches paths this agent is not allowed to change.",
  "diagnosis-only": "This repository is configured in comment-only mode.",
  unknown: "The root cause could not be determined reliably.",
};

export function noFixComment(input: {
  headSha: string;
  classification: NoFixClassification;
  rootCause: string;
  evidence: string;
  suggestion?: string;
  cloudAgentUrl?: string;
}): string {
  const agentLink = safeAgentLink(input.cloudAgentUrl);
  const lines = [
    `CI failed on \`${shortSha(input.headSha)}\`. No fix PR was opened. ${CLASSIFICATION_TEXT[input.classification]}${agentLink ? ` ([Cloud Agent run](${agentLink}))` : ""}`,
    "",
    "### Diagnosis",
    "",
    sanitizeMarkdown(input.rootCause, ROOT_CAUSE_CHARS),
    "",
    "### Failure output",
    "",
    codeBlock(input.evidence, EVIDENCE_CHARS),
  ];

  if (input.suggestion !== undefined && input.suggestion.trim() !== "") {
    lines.push("", "### Suggested next step", "", sanitizeMarkdown(input.suggestion, SUGGESTION_CHARS));
  }

  return comment(lines);
}

export function gatesRejectedComment(input: {
  headSha: string;
  violations: readonly Violation[];
  cloudAgentUrl?: string;
}): string {
  const agentLink = safeAgentLink(input.cloudAgentUrl);
  const items = input.violations
    .slice(0, 10)
    .map((violation) => {
      const target = violation.path === undefined ? "" : `${inlineCode(violation.path)}: `;
      return `- ${target}${inlineCode(violation.rule)} — ${plainInline(violation.message, 160)}`;
    });
  return comment([
    `CI failed on \`${shortSha(input.headSha)}\`. The Cloud Agent produced a candidate branch${agentLink ? ` ([run](${agentLink}))` : ""}, but it failed the safety gates, so no fix PR was opened:`,
    "",
    ...items,
  ]);
}

export function escalationComment(input: {
  reason: string;
  prs: readonly OpenedPr[];
  cloudAgentUrl?: string;
}): string {
  const agentLink = safeAgentLink(input.cloudAgentUrl);
  const open = input.prs.map((pr) => `#${pr.number}`).join(", ");
  return comment([
    `The agent stopped and needs a person: ${plainInline(input.reason, 200)}.${agentLink ? ` ([Cloud Agent run](${agentLink}))` : ""}`,
    ...(open === "" ? [] : ["", `Left open for reference: ${open}.`]),
  ]);
}

export function mergedComment(input: { number: number; stackedNumber?: number }): string {
  return comment([
    `Merged #${input.number} (two-way door) into this branch after its CI passed.`,
    ...(input.stackedNumber === undefined
      ? []
      : ["", `#${input.stackedNumber} (one-way door) now targets this branch and needs your review.`]),
  ]);
}

export function awaitingHumanComment(input: { reason: string; prs: readonly OpenedPr[] }): string {
  const open = input.prs.map((pr) => `#${pr.number} (${pr.door} door)`).join(", ");
  return comment([
    `Waiting for a person: ${plainInline(input.reason, 200)}.`,
    ...(open === "" ? [] : ["", `Open: ${open}.`]),
  ]);
}

export function supersededComment(input: { reason: "retry" | "new-commits" }): string {
  return comment([
    input.reason === "retry"
      ? "Closed: this attempt failed its own CI and a new attempt replaces it."
      : "Closed: the pull request it was built for has new commits.",
  ]);
}

export function attemptBudgetComment(input: { attempts: number }): string {
  return comment([
    `The agent has already made ${input.attempts} attempts on this pull request and will not start another. A person needs to take it from here.`,
  ]);
}
