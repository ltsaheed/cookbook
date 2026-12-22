import assert from "node:assert/strict";
import { test } from "node:test";
import { openEvalFixture } from "../bot/lib/eval-fixture.js";
import { finalizeFix } from "../bot/lib/finalize-fix.js";
import { launchFix } from "../bot/lib/launch-fix.js";
import { reportNoFix } from "../bot/lib/remediation.js";
import { SCENARIOS } from "./fixtures.js";

for (const [id, scenario] of Object.entries(SCENARIOS)) {
  test(`eval fixture "${id}" succeeds end-to-end offline`, async () => {
    const { deps, github, record } = await openEvalFixture(scenario.fixture);

    if ("report" in scenario.reference) {
      const res = (await reportNoFix(deps, record, scenario.reference.report)) as { status: string };
      assert.equal(res.status, "reported");
      assert.equal(github.allFixPrs().length, 0);
      assert.equal(github.commentsOn(record.pr.number).length, 1);
      return;
    }

    const launched = (await launchFix(deps, record, scenario.reference.launch)) as {
      status: string;
      agentId: string;
    };
    assert.equal(launched.status, "launched");

    const finalized = (await finalizeFix(deps, record)) as {
      status: string;
      shape: string;
      pullRequests: Array<{ number: number; door: string }>;
    };
    assert.equal(finalized.status, "opened");
    assert.equal(finalized.shape, scenario.reference.expectedShape);
    assert.ok(finalized.pullRequests.length >= 1);
    assert.equal(github.commentsOn(record.pr.number).length, 1);
  });
}
