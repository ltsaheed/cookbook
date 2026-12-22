import { pullSubject } from "./feedback/github-events.js";
import { repoFullName } from "./github.js";
import { supersededComment } from "./pr-body.js";
import type { Deps } from "./runtime.js";
import { type CaseRecord, stackPrs } from "./state.js";

export async function closeSupersededFix(
  deps: Deps,
  record: CaseRecord,
  reason: "retry" | "new-commits",
  /** True when another attempt follows. The author is then asked about that one instead. */
  triesAgain: boolean,
): Promise<void> {
  const body = supersededComment({ reason });
  for (const fix of stackPrs(record.fix)) {
    if (fix.state !== "open") {
      continue;
    }
    if (triesAgain) {
      await deps.feedback.workReplaced(pullSubject(repoFullName(record.repo), fix.number));
    }

    try {
      await deps.api.createComment(fix.number, body);
      await deps.api.updatePull(fix.number, { state: "closed" });
      fix.state = "closed";
    } catch {
      deps.log("close-fix-failed", { pr: fix.number });
    }
  }
}
