import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";
import { actuate, nextLabels } from "../bot/lib/actuate.js";
import { boundIssueKey, formatBuildPrompt, parseBuildEvent } from "../bot/lib/parse-event.js";

describe("parse-event", () => {
  it("parses valid Jira webhook payloads when the trigger label is present", () => {
    const result = parseBuildEvent(
      {
        issueKey: "ACME-42",
        summary: "Add retry to webhook",
        description: "Technical specification: retry 3 times.",
        projectKey: "ACME",
        issueType: "Task",
        labels: ["backend", "cursor-build"],
      },
      { label: "cursor-build", requireLabel: true },
    );

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.issue.issueKey, "ACME-42");
      assert.deepEqual(result.issue.labels, ["backend", "cursor-build"]);
      assert.match(formatBuildPrompt(result.issue), /issueKey: ACME-42/);
    }
  });

  it("ignores webhook payloads missing the required trigger label", () => {
    const result = parseBuildEvent(
      {
        issueKey: "ACME-42",
        labels: ["backend"],
      },
      { label: "cursor-build", requireLabel: true },
    );

    assert.deepEqual(result, { ok: false, ignored: true });
  });

  it("binds issueKey to a valid continuationKey", () => {
    assert.equal(boundIssueKey("ACME-10", "ACME-99"), "ACME-10");
    assert.equal(boundIssueKey("not-a-key", "ACME-99"), "ACME-99");
    assert.equal(boundIssueKey(undefined, "ACME-99"), "ACME-99");
  });
});

describe("actuate", () => {
  it("computes nextLabels for claim, record, abort drop, and abort restore", () => {
    assert.deepEqual(
      nextLabels(["backend", "cursor-build"], { action: "claim" }, "cursor-build"),
      ["backend", "cursor-build-in-progress"],
    );
    assert.deepEqual(
      nextLabels(["backend", "cursor-build-in-progress"], { action: "record" }, "cursor-build"),
      ["backend", "cursor-build-done"],
    );
    assert.deepEqual(
      nextLabels(["backend", "cursor-build"], { action: "abort", abort: "drop" }, "cursor-build"),
      ["backend"],
    );
    assert.deepEqual(
      nextLabels(
        ["backend", "cursor-build-in-progress"],
        { action: "abort", abort: "restore" },
        "cursor-build",
      ),
      ["backend", "cursor-build"],
    );
  });

  it("skips actuation during eval runs", async () => {
    const mcp: HostMcpRegistry = {
      names: () => [],
      listTools: async () => [],
      callTool: async () => {
        throw new Error("should not be called");
      },
    };
    const result = await actuate({
      change: { action: "claim" },
      issueKey: "ACME-42",
      cloudId: "cloud-1",
      prefix: "cursor-build",
      mcp,
      tracker: { kind: "jira", readConnection: "tracker", writeConnection: "writes" },
      purpose: "eval",
    });

    assert.deepEqual(result, { status: "skipped", reason: "eval" });
  });

  it("posts comment, updates labels, and links PR on record without duplicating marked comments", async () => {
    const calls: Array<{ connection: string; tool: string; args: Record<string, unknown> }> = [];
    const traceAttrs: Array<Record<string, string | number | boolean>> = [];
    const metricAttrs: Array<Record<string, string | number | boolean>> = [];
    const logAttrs: Array<Record<string, string | number | boolean>> = [];
    const mcp: HostMcpRegistry = {
      names: () => ["tracker", "writes"],
      listTools: async () => [],
      callTool: async (connection, tool, args): Promise<HostMcpCallResult> => {
        calls.push({ connection, tool, args: args ?? {} });
        if (tool === "getJiraIssue") {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  fields: {
                    labels: ["cursor-build-in-progress"],
                    comment: { comments: [] },
                  },
                }),
              },
            ],
          };
        }
        return { content: [{ type: "text", text: "ok" }] };
      },
    };

    const result = await actuate({
      change: { action: "record" },
      issueKey: "ACME-42",
      cloudId: "cloud-1",
      comment: "PR: https://github.com/example/repo/pull/1",
      pullRequestUrl: "https://github.com/example/repo/pull/1",
      prefix: "cursor-build",
      mcp,
      tracker: { kind: "jira", readConnection: "tracker", writeConnection: "writes" },
      telemetry: {
        setTraceAttributes: (attrs) => traceAttrs.push(attrs),
        setMetricAttributes: (attrs) => metricAttrs.push(attrs),
        setLogAttributes: (attrs) => logAttrs.push(attrs),
      },
    });

    assert.deepEqual(result, {
      status: "acted",
      labels: ["cursor-build-done"],
      commented: true,
      remoteLink: "linked",
    });
    assert.deepEqual(traceAttrs, [{ "ticket.key": "ACME-42", "ticket.action": "record" }]);
    assert.deepEqual(metricAttrs, [{ "ticket.action": "record" }]);
    assert.deepEqual(logAttrs, [{ "ticket.key": "ACME-42", "ticket.action": "record" }]);
    assert.deepEqual(
      calls.map((c) => `${c.connection}:${c.tool}`),
      [
        "tracker:getJiraIssue",
        "writes:addCommentToJiraIssue",
        "writes:editJiraIssue",
        "writes:addTeamworkGraphContext",
      ],
    );
  });
});
