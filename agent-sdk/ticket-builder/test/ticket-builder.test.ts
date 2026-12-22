import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";
import { actuate, nextLabels, type ActuateInput } from "../bot/lib/actuate.js";
import {
  boundIssueKey,
  formatBuildPrompt,
  parseLinearWebhook,
  parseQueueEvent,
} from "../bot/lib/parse-event.js";

const NOW = 1_767_225_600_000;
const TRIGGER = { id: "label-trigger", name: "cursor-build" };
const IN_PROGRESS = { id: "label-in-progress", name: "cursor-build-in-progress" };
const BACKEND = { id: "label-backend", name: "backend" };

type Attributes = Record<string, string | number | boolean>;

function delivery(overrides: {
  action?: string;
  type?: string;
  labels?: Array<{ id: string; name: string }>;
  updatedFrom?: Record<string, unknown>;
  webhookTimestamp?: unknown;
}): Record<string, unknown> {
  return {
    action: overrides.action ?? "update",
    type: overrides.type ?? "Issue",
    data: {
      id: "issue-id",
      identifier: "ACME-42",
      title: "Add retry to webhook",
      description: "Technical specification: retry 3 times.",
      team: { id: "team-id", key: "ACME", name: "Acme" },
      labels: overrides.labels ?? [BACKEND, TRIGGER],
    },
    updatedFrom: overrides.updatedFrom ?? { labelIds: [BACKEND.id] },
    webhookTimestamp: "webhookTimestamp" in overrides ? overrides.webhookTimestamp : NOW,
  };
}

function parse(body: unknown) {
  return parseLinearWebhook(body, { label: "cursor-build", nowMs: NOW });
}

const IGNORED = { ok: false, reason: "ignored" };
const STALE = { ok: false, reason: "stale" };

describe("parseLinearWebhook", () => {
  it("accepts an update that adds the trigger label", () => {
    const result = parse(delivery({}));
    assert.ok(result.ok);
    assert.deepEqual(result.issue, {
      issueKey: "ACME-42",
      title: "Add retry to webhook",
      description: "Technical specification: retry 3 times.",
      teamKey: "ACME",
      labels: ["backend", "cursor-build"],
    });
    assert.match(formatBuildPrompt(result.issue), /issueKey: ACME-42/);
  });

  it("accepts an issue created with the trigger label", () => {
    assert.equal(parse({ ...delivery({ action: "create" }), updatedFrom: undefined }).ok, true);
  });

  it("ignores deliveries that did not add the trigger label", () => {
    assert.deepEqual(parse(delivery({ labels: [BACKEND], updatedFrom: { labelIds: [] } })), IGNORED);
    assert.deepEqual(parse(delivery({ updatedFrom: { title: "Old title" } })), IGNORED);
    assert.deepEqual(parse(delivery({ updatedFrom: { labelIds: [TRIGGER.id] } })), IGNORED);
    assert.deepEqual(parse(delivery({ action: "remove" })), IGNORED);
    assert.deepEqual(parse(delivery({ type: "Comment" })), IGNORED);
  });

  it("ignores the edit that abort_build restore makes", () => {
    const updatedFrom = { labelIds: [BACKEND.id, IN_PROGRESS.id] };
    assert.deepEqual(parse(delivery({ updatedFrom })), IGNORED);
    assert.deepEqual(
      parse(delivery({ labels: [BACKEND, IN_PROGRESS, TRIGGER], updatedFrom })),
      IGNORED,
    );
  });

  it("rejects old and undated deliveries", () => {
    assert.deepEqual(parse(delivery({ webhookTimestamp: NOW - 6 * 60_000 })), STALE);
    assert.deepEqual(parse(delivery({ webhookTimestamp: undefined })), STALE);
    assert.deepEqual(parse(delivery({ webhookTimestamp: Number.NaN })), STALE);
  });
});

describe("parseQueueEvent", () => {
  it("takes an issue key and rejects a body without one", () => {
    const result = parseQueueEvent({ issueKey: "ACME-42" });
    assert.ok(result.ok);
    assert.equal(result.issue.teamKey, "ACME");
    assert.equal(parseQueueEvent({ issueKey: "nope" }).ok, false);
    assert.equal(parseQueueEvent("ACME-42").ok, false);
  });
});

describe("boundIssueKey", () => {
  it("prefers a valid continuation key", () => {
    assert.equal(boundIssueKey("ACME-10", "ACME-99"), "ACME-10");
    assert.equal(boundIssueKey("not-a-key", "ACME-99"), "ACME-99");
    assert.equal(boundIssueKey(undefined, "ACME-99"), "ACME-99");
  });
});

describe("nextLabels", () => {
  it("moves labels for claim, record, drop, and restore", () => {
    const cases: Array<[string[], Parameters<typeof nextLabels>[1], string[]]> = [
      [["backend", "cursor-build"], { action: "claim" }, ["backend", "cursor-build-in-progress"]],
      [["backend", "cursor-build-in-progress"], { action: "record" }, ["backend", "cursor-build-done"]],
      [["backend", "cursor-build"], { action: "abort", abort: "drop" }, ["backend"]],
      [
        ["backend", "cursor-build-in-progress"],
        { action: "abort", abort: "restore" },
        ["backend", "cursor-build"],
      ],
    ];
    for (const [current, change, expected] of cases) {
      assert.deepEqual(nextLabels(current, change, "cursor-build"), expected);
    }
  });
});

function fakeLinear(options: {
  labels: string[];
  commentPages?: string[][];
  unknownLabels?: string[];
  failLinks?: boolean;
}) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let labels = options.labels;
  const pages = options.commentPages ?? [[]];
  const reply = (value: unknown): HostMcpCallResult => ({
    content: [{ type: "text", text: JSON.stringify(value) }],
  });

  const mcp: HostMcpRegistry = {
    names: () => ["tracker", "writes"],
    listTools: async () => [],
    callTool: async (connection, tool, args = {}) => {
      calls.push({ tool: `${connection}:${tool}`, args });
      switch (tool) {
        case "get_issue":
          return reply({ id: "ACME-42", labels });
        case "list_comments": {
          const page = Number(args.cursor ?? 0);
          const last = page >= pages.length - 1;
          return reply({
            comments: (pages[page] ?? []).map((body) => ({ body })),
            hasNextPage: !last,
            ...(last ? {} : { cursor: String(page + 1) }),
          });
        }
        case "save_issue": {
          if (args.links !== undefined && options.failLinks === true) {
            return { ...reply("link refused"), isError: true };
          }
          const remove = (args.removeLabels ?? []) as string[];
          const add = (args.addLabels ?? []) as string[];
          labels = [
            ...labels.filter((label) => !remove.includes(label)),
            ...add.filter((label) => options.unknownLabels?.includes(label) !== true),
          ];
          return reply("ok");
        }
        default:
          return reply("ok");
      }
    },
  };

  return { calls, mcp };
}

function run(mcp: HostMcpRegistry, input: Partial<ActuateInput> & Pick<ActuateInput, "change">) {
  return actuate({
    issueKey: "ACME-42",
    prefix: "cursor-build",
    mcp,
    tracker: { kind: "linear", readConnection: "tracker", writeConnection: "writes" },
    ...input,
  });
}

describe("actuate", () => {
  it("skips actuation during eval runs", async () => {
    const { calls, mcp } = fakeLinear({ labels: ["cursor-build"] });
    const result = await run(mcp, { change: { action: "claim" }, purpose: "eval" });
    assert.deepEqual(result, { status: "skipped", reason: "eval" });
    assert.deepEqual(calls, []);
  });

  it("claims with incremental label edits", async () => {
    const { calls, mcp } = fakeLinear({ labels: ["backend", "cursor-build"] });
    const result = await run(mcp, { change: { action: "claim" } });

    assert.deepEqual(result, {
      status: "acted",
      labels: ["backend", "cursor-build-in-progress"],
      commented: false,
      pullRequestLink: "skipped",
    });
    assert.deepEqual(calls[1], {
      tool: "writes:save_issue",
      args: {
        id: "ACME-42",
        addLabels: ["cursor-build-in-progress"],
        removeLabels: ["cursor-build"],
      },
    });
  });

  it("refuses to claim an issue that is unlabeled, in progress, or done", async () => {
    for (const labels of [
      ["backend"],
      ["cursor-build", "cursor-build-in-progress"],
      ["cursor-build", "cursor-build-done"],
    ]) {
      const { calls, mcp } = fakeLinear({ labels });
      const result = await run(mcp, { change: { action: "claim" } });
      assert.equal(result.status, "failed");
      assert.deepEqual(calls.map((call) => call.tool), ["tracker:get_issue"]);
    }
  });

  it("fails the claim when Linear does not add the label", async () => {
    const { mcp } = fakeLinear({
      labels: ["cursor-build"],
      unknownLabels: ["cursor-build-in-progress"],
    });
    const result = await run(mcp, { change: { action: "claim" } });
    assert.ok(result.status === "failed");
    assert.match(result.message, /did not add cursor-build-in-progress/);
  });

  it("records the comment, labels, pull request link, and telemetry", async () => {
    const traceAttrs: Attributes[] = [];
    const metricAttrs: Attributes[] = [];
    const logAttrs: Attributes[] = [];
    const url = "https://github.com/example/repo/pull/1";
    const { calls, mcp } = fakeLinear({ labels: ["cursor-build-in-progress"] });

    const result = await run(mcp, {
      change: { action: "record" },
      comment: `PR: ${url}`,
      pullRequestUrl: url,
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
      pullRequestLink: "linked",
    });
    assert.deepEqual(traceAttrs, [{ "ticket.key": "ACME-42", "ticket.action": "record" }]);
    assert.deepEqual(metricAttrs, [{ "ticket.action": "record" }]);
    assert.deepEqual(logAttrs, [{ "ticket.key": "ACME-42", "ticket.action": "record" }]);

    assert.deepEqual(calls.map((call) => call.tool), [
      "tracker:get_issue",
      "tracker:list_comments",
      "writes:save_comment",
      "writes:save_issue",
      "tracker:get_issue",
      "writes:save_issue",
    ]);
    assert.deepEqual(calls[2]?.args, {
      issueId: "ACME-42",
      body: `PR: ${url}\n\n\`ticket-builder:record:ACME-42\``,
    });
    assert.deepEqual(calls[5]?.args, { id: "ACME-42", links: [{ url, title: "Pull request" }] });
  });

  it("keeps the record when the pull request link fails", async () => {
    const { mcp } = fakeLinear({ labels: ["cursor-build-in-progress"], failLinks: true });
    const result = await run(mcp, {
      change: { action: "record" },
      comment: "Done",
      pullRequestUrl: "https://github.com/example/repo/pull/1",
    });
    assert.ok(result.status === "acted");
    assert.equal(result.pullRequestLink, "failed");
    assert.deepEqual(result.labels, ["cursor-build-done"]);
  });

  it("finds an earlier marker on a later page of comments", async () => {
    const { calls, mcp } = fakeLinear({
      labels: ["cursor-build-in-progress"],
      commentPages: [["Unrelated"], ["Blocked\n\n`ticket-builder:restore:ACME-42`"]],
    });

    const result = await run(mcp, {
      change: { action: "abort", abort: "restore" },
      comment: "Blocked",
    });

    assert.ok(result.status === "acted");
    assert.equal(result.commented, false);
    assert.deepEqual(result.labels, ["cursor-build"]);
    assert.equal(calls.some((call) => call.tool === "writes:save_comment"), false);
  });
});
