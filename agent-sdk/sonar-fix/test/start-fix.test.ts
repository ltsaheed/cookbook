import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { startOnce } from "../bot/lib/start-once.js";
import { fixDecision } from "../bot/lib/run.js";
import { memoryKv } from "./fake-feedback.js";

const RUN = { repo: "owner/repo", buildId: 1001, attempt: 1 };
const PROJECT_DIR = join(import.meta.dirname, "..");

describe("starting a fix", () => {
  it("starts once when the same event arrives again", async () => {
    const kv = memoryKv();
    assert.equal(await startOnce(kv, RUN, async () => "session"), "session");
    assert.equal(
      await startOnce(kv, RUN, async () => assert.fail("started twice")),
      undefined,
    );
  });

  it("starts once when two deliveries arrive together", async () => {
    const kv = memoryKv();
    let starts = 0;
    const start = async (): Promise<number> => (starts += 1);
    await Promise.all([startOnce(kv, RUN, start), startOnce(kv, RUN, start)]);
    assert.equal(starts, 1);
  });

  it("starts again for another build or a re-run of the same build", async () => {
    const kv = memoryKv();
    await startOnce(kv, RUN, async () => "first");
    assert.equal(await startOnce(kv, { ...RUN, buildId: 1002 }, async () => "other"), "other");
    assert.equal(await startOnce(kv, { ...RUN, attempt: 2 }, async () => "re-run"), "re-run");
  });

  it("lets a redelivery try again when the start failed", async () => {
    const kv = memoryKv();
    const failed = startOnce(kv, RUN, async () => {
      throw new Error("no session");
    });
    await assert.rejects(failed, /no session/);
    assert.equal(await startOnce(kv, RUN, async () => "session"), "session");
  });

  it("reads the attempt from the event", async () => {
    const file = join(PROJECT_DIR, "fixtures", "github", "workflow_run.completed.json");
    const payload = JSON.parse(await readFile(file, "utf8"));
    const attempt = (change: object): number | undefined =>
      fixDecision({ ...payload, workflow_run: { ...payload.workflow_run, ...change } }, () => true)
        ?.attempt;
    assert.equal(attempt({ run_attempt: undefined }), 1);
    assert.equal(attempt({ run_attempt: 2 }), 2);
  });
});
