import assert from "node:assert/strict";
import test from "node:test";

import type { HostKvApi, JsonValue } from "@grok/agent-sdk";

import { deliverDailyReport, type DeliveryResult } from "../bot/lib/delivery.js";
import { buildDailyArtifacts } from "../bot/lib/pipeline.js";
import { SECTIONS } from "../bot/lib/theme.js";

const CHANNEL = "C0123ABCDEF";
const THREAD_TS = "1796000000.000100";
const slackEnv: NodeJS.ProcessEnv = {
  FINOPS_ANALYSIS_BOT_DATA_SOURCE: "sample",
  FINOPS_ANALYSIS_BOT_BUSINESS_ID: "cursor",
  FINOPS_ANALYSIS_BOT_DELIVERY: "slack",
  FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN: "xoxb-test",
  FINOPS_ANALYSIS_BOT_SLACK_CHANNEL: CHANNEL,
  FINOPS_ANALYSIS_BOT_TIMEZONE: "UTC",
};

interface ICall {
  method: string;
  fields: Record<string, unknown>;
  bytes: Buffer;
}

interface IHarness {
  calls: ICall[];
  files: Map<string, string | Uint8Array>;
  /** Fails the nth chart upload, counted from 1. Zero fails none. */
  failUpload: number;
  deliver: (reportDate: string, env?: NodeJS.ProcessEnv) => Promise<DeliveryResult>;
  posts: (method: string) => ICall[];
}

/** An in-memory Slack, key-value store, and file store. */
function harness(): IHarness {
  const store = new Map<string, JsonValue>();
  const calls: ICall[] = [];
  const files = new Map<string, string | Uint8Array>();
  let uploads = 0;
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const bytes = await new Response(init?.body).bytes();
    const method = url.pathname.split("/").at(-1) ?? "";
    calls.push({ method, fields: readFields(init, bytes), bytes: Buffer.from(bytes) });
    switch (method) {
      case "chat.postMessage":
        return Response.json({ ok: true, ts: THREAD_TS });
      case "files.getUploadURLExternal":
        uploads += 1;
        return Response.json({
          ok: true,
          upload_url: "https://files.slack.com/upload/v1/chart",
          file_id: `F${uploads}`,
        });
      case "chart":
        return new Response("", { status: uploads === state.failUpload ? 500 : 200 });
      default:
        return Response.json({ ok: true });
    }
  };
  const kv: Pick<HostKvApi, "get" | "put"> = {
    get: async (key: string) => structuredClone(store.get(key)),
    put: async (key: string, value: JsonValue) => {
      store.set(key, structuredClone(value));
    },
  };
  const state: IHarness = {
    calls,
    files,
    failUpload: 0,
    deliver: (reportDate, env = slackEnv) =>
      deliverDailyReport({
        reportDate,
        env,
        kv,
        fetchFn,
        files: {
          write: async (name, contents) => {
            files.set(name, contents);
          },
        },
      }),
    posts: (method) => calls.filter((call) => call.method === method),
  };
  return state;
}

function readFields(init: RequestInit | undefined, bytes: Uint8Array): Record<string, unknown> {
  const type = new Headers(init?.headers).get("content-type") ?? "";
  const text = Buffer.from(bytes).toString("utf8");
  if (type.includes("json")) {
    return JSON.parse(text);
  }
  return type.includes("urlencoded") ? Object.fromEntries(new URLSearchParams(text)) : {};
}

test("Slack gets one parent message and one threaded PNG reply per section", async () => {
  const slack = harness();
  const result = await slack.deliver("2026-11-29");
  const artifacts = await buildDailyArtifacts("2026-11-29", slackEnv);
  assert.equal(result.delivered, "slack");
  assert.equal(result.threadTs, THREAD_TS);
  assert.equal(result.chartCount, SECTIONS.length);

  const parents = slack.posts("chat.postMessage");
  assert.equal(parents.length, 1);
  assert.equal(slack.calls[0], parents[0]);
  assert.equal(parents[0]?.fields.channel, CHANNEL);
  assert.equal(parents[0]?.fields.text, artifacts.highlights);
  assert.match(artifacts.highlights, /^\*FinOps Report - 2026-11-29\*/);

  const uploads = slack.posts("chart");
  const replies = slack.posts("files.completeUploadExternal");
  assert.equal(replies.length, SECTIONS.length);
  artifacts.sections.forEach((section, index) => {
    const fields = replies[index]?.fields;
    assert.equal(fields?.thread_ts, THREAD_TS);
    assert.equal(fields?.channel_id, CHANNEL);
    assert.equal(fields?.initial_comment, section.summary);
    assert.ok(uploads[index]?.bytes.equals(section.png), section.id);
  });
  const reserved = slack.posts("files.getUploadURLExternal").map((call) => call.fields.filename);
  assert.equal(reserved[0], "grok-build-finops-2026-11-29-01-spend-by-team.png");
});

test("a second run of the same day is deduped and calls Slack zero times", async () => {
  const slack = harness();
  const first = await slack.deliver("2026-11-29");
  const callCount = slack.calls.length;
  const second = await slack.deliver("2026-11-29");
  assert.deepEqual(second, { ...first, delivered: "deduped" });
  assert.equal(slack.calls.length, callCount);
});

test("another day gets its own thread", async () => {
  const slack = harness();
  await slack.deliver("2026-11-29");
  const other = await slack.deliver("2026-11-28");
  assert.equal(other.delivered, "slack");
  assert.equal(slack.posts("chat.postMessage").length, 2);
});

test("a run that failed midway continues its thread", async () => {
  const slack = harness();
  slack.failUpload = 3;
  await assert.rejects(slack.deliver("2026-11-29"), /Slack file upload failed with HTTP 500/);
  assert.equal(slack.posts("files.completeUploadExternal").length, 2);
  slack.failUpload = 0;
  const resumed = await slack.deliver("2026-11-29");
  assert.equal(resumed.delivered, "slack");
  assert.equal(slack.posts("chat.postMessage").length, 1);
  const summaries = slack
    .posts("files.completeUploadExternal")
    .map((call) => String(call.fields.initial_comment).split("\n")[0]);
  assert.deepEqual(
    summaries,
    SECTIONS.map(({ title }) => `*${title}*`),
  );
  assert.equal((await slack.deliver("2026-11-29")).delivered, "deduped");
});

test("file delivery stores the message and the charts and never calls Slack", async () => {
  const slack = harness();
  const result = await slack.deliver("2026-11-29", {
    ...slackEnv,
    FINOPS_ANALYSIS_BOT_DELIVERY: "file",
  });
  assert.equal(result.delivered, "file");
  assert.equal(result.threadTs, null);
  assert.equal(slack.calls.length, 0);
  assert.equal(slack.files.get("cursor/2026-11-29.highlights.txt"), result.highlights);
  assert.equal(slack.files.size, SECTIONS.length + 1);
  assert.ok(slack.files.has("cursor/2026-11-29/05-daily-trend.png"));
});
