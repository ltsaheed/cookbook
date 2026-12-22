import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadProject } from "@grok/agent-sdk";
import agent from "../bot/agent.js";
import { HOSTING_EGRESS_DOMAINS } from "../bot/lib/config.js";

/**
 * Loads the project the way `agent-sdk serve` does and pins the surface the
 * model and the network can reach. Any unintended tool, skill, hook, channel,
 * or egress change fails here immediately.
 */

const PROJECT_DIR = join(import.meta.dirname, "..");

test("project loads strictly with no diagnostics and exposes the exact intended surface", async () => {
  const project = await loadProject(PROJECT_DIR, { strict: true });
  const { info } = project;

  assert.deepEqual(
    info.tools.map((tool) => tool.name).sort(),
    ["finalize_fix", "get_failure", "launch_fix", "read_repo_file", "report_no_fix"],
  );
  assert.deepEqual(
    info.skills.map((skill) => skill.name).sort(),
    ["merge-danger", "triage-ci-failure"],
  );
  assert.deepEqual(info.hooks, []);
  assert.deepEqual(info.connections, []);
  assert.deepEqual(info.subagents, []);
  assert.deepEqual(info.schedules, []);

  assert.equal(info.extensions.length, 1);
  const cloud = info.extensions[0]!;
  assert.equal(cloud.name, "cloud");
  assert.deepEqual(cloud.tools, []);
  assert.deepEqual(cloud.skills, []);
  assert.deepEqual(cloud.channels, ["cloud__cursor-cloud-agents"]);
  assert.deepEqual(cloud.reminders, ["cloud__cloud-agent-stop-watch"]);

  const github = info.channels.find((channel) => channel.id === "github");
  assert.deepEqual(github?.githubWebhookEvents, [
    "workflow_run",
    "issue_comment",
    "pull_request_review_comment",
    "pull_request_review",
    "pull_request",
  ]);
  assert.deepEqual(
    info.channels.map((channel) => channel.id).sort(),
    ["cloud__cursor-cloud-agents", "github", "http", "slack"],
  );
  assert.deepEqual(info.artifacts, { kinds: ["feedback"], agentTool: false, max: 100_000 });

  assert.deepEqual(info.hosting?.egressDomains, [...HOSTING_EGRESS_DOMAINS]);
  assert.deepEqual([...(info.hosting?.secretNames ?? [])].sort(), [
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    "OTEL_SERVICE_NAME",
  ]);
  assert.deepEqual(info.concurrency, { maxRunningTurns: 2 });
});

test("model has read-only workspace tools in a sandbox and nothing else built in", () => {
  assert.deepEqual(agent.tools, ["read", "grep", "glob", "ls"]);
  assert.equal(agent.local?.sandbox, true);
});

test("workflow_run webhook fixtures are payloads for a watched repository", async () => {
  const dir = join(PROJECT_DIR, "fixtures", "github");
  const files = (await readdir(dir)).filter((file) => file.startsWith("workflow_run.")).sort();
  assert.deepEqual(files, [
    "workflow_run.completed.failure.json",
    "workflow_run.completed.fix-branch.json",
    "workflow_run.completed.fork.json",
  ]);

  for (const file of files) {
    const payload = JSON.parse(await readFile(join(dir, file), "utf8")) as {
      action: string;
      repository: { full_name: string };
      workflow_run: { id: number; head_sha: string };
    };
    assert.equal(payload.action, "completed", file);
    assert.equal(payload.repository.full_name, "acme/checkout", file);
    assert.ok(Number.isInteger(payload.workflow_run.id), file);
    assert.match(payload.workflow_run.head_sha, /^[0-9a-f]{40}$/, file);
  }
});
