import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadProject } from "@grok/agent-sdk";
import agent from "../bot/agent.js";
import tracker from "../bot/mcp-connections/tracker.js";

const PROJECT_DIR = join(import.meta.dirname, "..");

const EXPECTED_JIRA_READ_TOOLS = [
  "getAccessibleAtlassianResources",
  "getJiraIssue",
  "searchJiraIssuesUsingJql",
  "getJiraIssueRemoteIssueLinks",
  "getJiraProjectIssueTypesMetadata",
  "getJiraIssueTypeMetaWithFields",
];

describe("ticket-breakdown project", () => {
  it("loads strictly with no diagnostics and exposes the expected read-only surface", async () => {
    const project = await loadProject(PROJECT_DIR, { strict: true });
    const { info } = project;

    assert.deepEqual(
      info.tools.map((tool) => tool.name),
      ["record_breakdown"],
    );
    assert.deepEqual(
      info.skills.map((skill) => skill.name).sort(),
      ["estimation", "hierarchy", "rework", "slicing"],
    );
    assert.deepEqual(info.hooks, ["ask-feedback"]);
    assert.deepEqual(
      info.channels.map((channel) => channel.id).sort(),
      ["http", "slack"],
    );
    assert.deepEqual(info.subagents, []);
    assert.deepEqual(
      info.schedules.map((schedule) => schedule.name),
      ["check-jira"],
    );
    assert.deepEqual(
      info.connections.map((conn) => conn.name),
      ["tracker"],
    );
  });

  it("restricts workspace tools to read-only sandbox", () => {
    assert.deepEqual(agent.tools, ["read"]);
    assert.equal(agent.local?.sandbox, true);
  });

  it("configures Jira MCP connection with read-only tools only", () => {
    assert.ok("cursorAccount" in tracker && tracker.cursorAccount === true);
    assert.deepEqual(tracker.servers, ["Jira"]);
    assert.equal(tracker.advertiseTools, true);
    assert.deepEqual(tracker.tools, EXPECTED_JIRA_READ_TOOLS);
  });

  it("declares OTLP telemetry secrets and egressDomains placeholder in hosting config", async () => {
    const project = await loadProject(PROJECT_DIR, { strict: true });
    const { hosting } = project.info;

    assert.ok(hosting, "hosting config should be defined");
    assert.deepEqual(agent.hosting?.egressDomains, []);
    assert.deepEqual(hosting.secretNames, [
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_EXPORTER_OTLP_HEADERS",
      "OTEL_SERVICE_NAME",
      "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    ]);

    const envExample = await readFile(join(PROJECT_DIR, ".env.example"), "utf8");
    assert.match(envExample, /^#\s*OTEL_EXPORTER_OTLP_ENDPOINT=/m);
    assert.match(envExample, /^#\s*OTEL_EXPORTER_OTLP_HEADERS=/m);
    assert.match(envExample, /^#\s*OTEL_SERVICE_NAME=ticket-breakdown-agent$/m);
    assert.match(envExample, /^#\s*OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=/m);
  });

  it("uses placeholder project key ACME in instructions and README", async () => {
    const [instructions, readme] = await Promise.all([
      readFile(join(PROJECT_DIR, "bot/instructions.md"), "utf8"),
      readFile(join(PROJECT_DIR, "README.md"), "utf8"),
    ]);

    assert.match(instructions, /`ACME`/);
    assert.match(readme, /`ACME`/);
  });
});
