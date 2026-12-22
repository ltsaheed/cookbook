import { effectiveConfigFor } from "./config.js";
import { isFailedConclusion } from "./eligibility.js";
import { evaluateFixPr, refreshAfter } from "./evaluate-fix-pr.js";
import { repoFullName } from "./github.js";
import { withLock } from "./lock.js";
import { decideGate, type Decision } from "./merge-gate.js";
import { ignored, type Outcome, turnOutcome } from "./outcome.js";
import {
  awaitingHumanComment,
  escalationComment,
  fixTitle,
  mergedComment,
  setSection,
  shortSha,
  stackNoteAfterMerge,
} from "./pr-body.js";
import type { Deps } from "./runtime.js";
import { parseFixBranch } from "./split-stack.js";
import { type CaseRecord, caseKey, stackPrs } from "./state.js";
import { closeSupersededFix } from "./supersede-fix.js";

export async function handleFixBranchRun(deps: Deps, branch: string): Promise<Outcome> {
  const repo = repoFullName(deps.api.repo);
  const effective = effectiveConfigFor(deps.config, repo);
  const parsed = parseFixBranch(effective.fixBranchPrefix, branch);
  if (parsed === undefined) {
    return ignored("unknown-fix-branch");
  }

  return withLock(caseKey(deps.api.repo, parsed.prNumber), async () => {
    const record = await deps.store.load(deps.api.repo, parsed.prNumber);
    if (record === undefined) {
      return ignored("no-case-for-fix-branch");
    }
    if (
      record.attempt !== parsed.attempt ||
      shortSha(record.headSha) !== parsed.sha8 ||
      record.status !== "fix-open"
    ) {
      return ignored("stale-fix-branch");
    }

    const stack = record.fix;
    if (stack === undefined || stackPrs(stack).length === 0) {
      return ignored("no-fix-recorded");
    }

    const failing = await deps.api.getPull(record.pr.number);
    const twoWay =
      stack.twoWay === undefined ? undefined : await evaluateFixPr(deps, stack.twoWay, record.failedRuns);
    const oneWay =
      stack.oneWay === undefined ? undefined : await evaluateFixPr(deps, stack.oneWay, record.failedRuns);

    await refreshAfter(deps, twoWay);
    await refreshAfter(deps, oneWay);

    // If a human already merged Part 1 of a stack, retarget Part 2 if GitHub didn't yet.
    if (
      twoWay !== undefined &&
      twoWay.gate.state === "merged" &&
      oneWay !== undefined &&
      oneWay.gate.state === "open" &&
      oneWay.liveBaseRef !== record.pr.headRef
    ) {
      const note = stackNoteAfterMerge({
        failingPr: { number: record.pr.number, headRef: record.pr.headRef },
        twoWayNumber: twoWay.fix.number,
      });
      await deps.api.updatePull(oneWay.fix.number, {
        base: record.pr.headRef,
        ...(oneWay.body === null ? {} : { body: setSection(oneWay.body, "stack", note) }),
      });
      oneWay.fix.baseBranch = record.pr.headRef;
    }

    const retriesLeft = Math.min(
      Math.max(0, effective.limits.maxRetries + 1 - record.attempt),
      Math.max(0, effective.limits.maxAttemptsPerPr - record.totalAttempts),
    );
    const decision = decideGate({
      autoMergeEnabled: effective.enabled && effective.autoMerge.enabled,
      failingPr: {
        open: failing.state === "open",
        expectedHeadSha: record.expectedHeadSha,
        currentHeadSha: failing.headSha,
      },
      twoWay: twoWay?.gate,
      oneWay: oneWay?.gate,
      retriesLeft: effective.enabled ? retriesLeft : 0,
    });

    const key = gateKey(decision, record);
    deps.log("gate", { pr: record.pr.number, decision: decision.kind });

    switch (decision.kind) {
      case "wait":
        await deps.store.save(record);
        return { kind: "done", action: "waiting" };

      case "await-human": {
        if (record.lastGate === key) {
          return { kind: "done", action: "already-notified" };
        }

        const openPrs = stackPrs(record.fix).filter((fix) => fix.state === "open");
        for (const fix of openPrs) {
          await deps.api.requestReviewers(fix.number, [record.pr.author]);
        }
        await deps.api.createComment(
          record.pr.number,
          awaitingHumanComment({
            reason: decision.reason,
            prs: openPrs.map((fix) => ({ number: fix.number, door: fix.door })),
          }),
        );

        record.status = "awaiting-human";
        record.lastGate = key;
        await deps.store.save(record);

        return { kind: "done", action: "awaiting-human" };
      }

      case "merge": {
        const fix = stack.twoWay;
        if (fix === undefined) {
          return { kind: "done", action: "no-two-way-pr" };
        }

        const stacked = stack.oneWay?.state === "open" ? stack.oneWay : undefined;
        const result = await deps.api.mergePull(fix.number, {
          sha: decision.sha,
          // Keep merge commit when Part 2 is stacked so Part 2's diff stays exact.
          method: stacked === undefined ? effective.autoMerge.method : "merge",
          title: fixTitle({
            door: "two-way",
            failedRuns: record.failedRuns,
            prNumber: record.pr.number,
          }),
        });

        if (!result.merged) {
          await deps.api.requestReviewers(fix.number, [record.pr.author]);
          await deps.api.createComment(
            record.pr.number,
            awaitingHumanComment({
              reason: "GitHub refused the merge",
              prs: [{ number: fix.number, door: fix.door }],
            }),
          );

          record.status = "awaiting-human";
          record.lastGate = key;
          await deps.store.save(record);

          return { kind: "done", action: "merge-refused" };
        }

        fix.state = "merged";
        record.expectedHeadSha = result.sha;
        record.lastGate = key;

        if (stacked !== undefined) {
          const note = stackNoteAfterMerge({
            failingPr: { number: record.pr.number, headRef: record.pr.headRef },
            twoWayNumber: fix.number,
          });
          await deps.api.updatePull(stacked.number, {
            base: record.pr.headRef,
            ...(oneWay?.body === null || oneWay?.body === undefined
              ? {}
              : { body: setSection(oneWay.body, "stack", note) }),
          });

          stacked.baseBranch = record.pr.headRef;
          await deps.api.requestReviewers(stacked.number, [record.pr.author]);
          record.status = "awaiting-human";
        } else {
          record.status = "merged";
        }

        await deps.api.createComment(
          record.pr.number,
          mergedComment({ number: fix.number, stackedNumber: stacked?.number }),
        );
        await deps.store.save(record);
        return { kind: "done", action: "merged-two-way" };
      }

      case "retry": {
        const failedPrs = stackPrs(record.fix);
        const top = failedPrs[failedPrs.length - 1];
        const failedRunIds: number[] = [];

        for (const fix of failedPrs) {
          const runs = await deps.api.listWorkflowRunsForSha(fix.sha);
          for (const run of runs) {
            if (isFailedConclusion(run.conclusion)) {
              failedRunIds.push(run.id);
            }
          }
        }

        await closeSupersededFix(deps, record, "retry", true);
        record.previousFix = {
          attempt: record.attempt,
          sha: top?.sha ?? record.headSha,
          prs: failedPrs.map((fix) => fix.number),
          failedRunIds,
        };

        record.attempt += 1;
        record.totalAttempts += 1;
        record.fix = undefined;
        record.cloudAgent = undefined;
        record.lastGate = undefined;
        record.status = "triaging";
        await deps.store.save(record);

        return turnOutcome(deps, record);
      }

      case "escalate": {
        if (record.lastGate === key) {
          return { kind: "done", action: "already-escalated" };
        }

        const openPrs = stackPrs(record.fix).filter((fix) => fix.state === "open");
        for (const fix of openPrs) {
          await deps.api.requestReviewers(fix.number, [record.pr.author]);
        }
        await deps.api.createComment(
          record.pr.number,
          escalationComment({
            reason: decision.reason,
            prs: openPrs.map((fix) => ({ number: fix.number, door: fix.door })),
          }),
        );

        record.status = "escalated";
        record.lastGate = key;
        await deps.store.save(record);

        return { kind: "done", action: "escalated" };
      }

      default: {
        const unreachable: never = decision;
        throw new Error(`unhandled gate decision: ${JSON.stringify(unreachable)}`);
      }
    }
  });
}

function gateKey(decision: Decision, record: CaseRecord): string {
  const detail =
    decision.kind === "await-human" || decision.kind === "escalate"
      ? decision.reason
      : decision.kind === "merge"
        ? decision.sha
        : "";
  return `${record.headSha}:${record.attempt}:${decision.kind}:${detail}`;
}
