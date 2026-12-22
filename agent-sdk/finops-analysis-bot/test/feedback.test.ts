import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { AuthContext, JsonValue } from "@grok/agent-sdk";
import { z } from "zod";

import artifacts from "../bot/artifacts.js";
import { canReceiveSlackEvents, feedbackSettings } from "../bot/lib/config.js";
import { deliverDailyReport, type IPostedReport } from "../bot/lib/delivery.js";
import { type IAskInput, askSample, decideAsk } from "../bot/lib/feedback/ask-policy.js";
import { cleanComment } from "../bot/lib/feedback/clean-comment.js";
import {
  createFeedback,
  type IFeedback,
  type IFeedbackSettings,
} from "../bot/lib/feedback/collect.js";
import { readFeedback } from "../bot/lib/feedback/export.js";
import { collectReply, sendExport } from "../bot/lib/feedback/inbound.js";
import {
  type FeedbackRecord,
  feedbackRecordSchema,
  toJsonl,
} from "../bot/lib/feedback/record.js";
import {
  commentFromReply,
  type IFeedbackSlack,
  reportHeadline,
  scoreFromAction,
} from "../bot/lib/feedback/slack.js";
import { readAgentVersion } from "../bot/lib/feedback/version.js";
import { projectRoot } from "../bot/lib/paths.js";
import { buildDailyArtifacts } from "../bot/lib/pipeline.js";
import { SECTIONS } from "../bot/lib/theme.js";

const CHANNEL = "C0123ABCDEF";
const DM = "D0123ABCDEF";
const THREAD_TS = "1796000000.000100";
const REPORT_URL = "https://example.slack.com/archives/C0123ABCDEF/p1796000000000100";
const NOW = new Date("2026-11-30T20:00:05Z");
const HOUR_MS = 3_600_000;

const SCHEDULE: AuthContext = {
  authenticator: "app",
  principalId: "agent-serve:app",
  principalType: "runtime",
};
const ALICE: AuthContext = {
  authenticator: "local-dev",
  principalId: "alice",
  principalType: "user",
};

const sampleEnv: NodeJS.ProcessEnv = { FINOPS_ANALYSIS_BOT_DATA_SOURCE: "sample" };
const slackEnv: NodeJS.ProcessEnv = {
  ...sampleEnv,
  FINOPS_ANALYSIS_BOT_DELIVERY: "slack",
  FINOPS_ANALYSIS_BOT_SLACK_BOT_TOKEN: "xoxb-test",
  FINOPS_ANALYSIS_BOT_SLACK_CHANNEL: CHANNEL,
};
const { report } = await buildDailyArtifacts("2026-11-29", sampleEnv);

type AskPost = Parameters<IFeedbackSlack["chat"]["postMessage"]>[0];

interface IHarness {
  feedback: IFeedback;
  clock: { now: Date };
  posts: AskPost[];
  updates: string[];
  privateNotes: { user: string; text: string }[];
  records: Map<string, FeedbackRecord>;
  failing: Set<"getPermalink" | "postMessage" | "postEphemeral">;
  deliver(input?: { auth?: AuthContext | null; threadTs?: string }): Promise<string>;
}

/** An in-memory Slack, key-value store and record store. */
function harness(
  overrides: Partial<IFeedbackSettings> = {},
  options: { canReceiveAnswers?: boolean } = {},
): IHarness {
  const store = new Map<string, JsonValue>();
  const state: Omit<IHarness, "feedback" | "deliver"> = {
    clock: { now: NOW },
    posts: [],
    updates: [],
    privateNotes: [],
    records: new Map(),
    failing: new Set(),
  };
  const failIfAsked = (method: "getPermalink" | "postMessage" | "postEphemeral"): void => {
    if (state.failing.has(method)) {
      throw new Error(`${method} failed`);
    }
  };
  const client: IFeedbackSlack = {
    chat: {
      async getPermalink() {
        failIfAsked("getPermalink");
        return { permalink: REPORT_URL };
      },
      async postMessage(input) {
        state.posts.push(input);
        failIfAsked("postMessage");
        const channel = input.channel.startsWith("U") ? DM : input.channel;
        return { channel, ts: `ask-${state.posts.length}` };
      },
      async postEphemeral({ user, text }) {
        failIfAsked("postEphemeral");
        state.privateNotes.push({ user, text });
      },
      async update({ blocks }) {
        state.updates.push(JSON.stringify(blocks));
      },
    },
  };
  const feedback = createFeedback({
    agentName: "finops-analysis-bot",
    agentVersion: async () => "0.1.0+test",
    settings: { ...feedbackSettings, slackUserIds: { alice: "U0ALICE" }, ...overrides },
    canReceiveAnswers: options.canReceiveAnswers ?? true,
    kv: {
      get: async (key) => structuredClone(store.get(key)),
      put: async (key, value) => {
        store.set(key, structuredClone(value));
      },
    },
    slack: async () => client,
    save: async (record) => {
      state.records.set(record.id, feedbackRecordSchema.parse(record));
    },
    now: () => state.clock.now,
    log: () => {},
  });
  return {
    ...state,
    feedback,
    deliver: ({ auth = SCHEDULE, threadTs = THREAD_TS } = {}) =>
      feedback.reportDelivered({ report, channelId: CHANNEL, threadTs, runId: "run-1", auth }),
  };
}

function reply(text: string, slackUserId = "U0SAM", ts = "1796000100.000200") {
  return { channelId: CHANNEL, threadTs: THREAD_TS, ts, slackUserId, text };
}

function directMessage(text: string, threadTs: string, ts = "1796000100.000200") {
  return { channelId: DM, threadTs, ts, slackUserId: "U0ALICE", text };
}

function click(score: number, slackUserId: string, channelId = CHANNEL) {
  return { channelId, messageTs: "ask-1", slackUserId, score };
}

function summary(records: Map<string, FeedbackRecord>) {
  return [...records.values()].map(({ source, person, score, comment, reaction }) => ({
    source,
    person: person.id,
    score,
    comment,
    reaction,
  }));
}

const askInput: IAskInput = {
  settings: { sampleRate: 1, minGapHours: 24 },
  alreadyAsked: false,
  lastAskedAt: undefined,
  now: NOW,
  sample: 0.999,
};

test("decideAsk applies the repeat rule, the gap and the sample rate", () => {
  assert.deepEqual(decideAsk(askInput), { ask: true });
  assert.deepEqual(decideAsk({ ...askInput, alreadyAsked: true }), {
    ask: false,
    reason: "already-asked",
  });
  const hoursAgo = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR_MS);
  assert.deepEqual(decideAsk({ ...askInput, lastAskedAt: hoursAgo(23.9) }), {
    ask: false,
    reason: "asked-recently",
  });
  assert.deepEqual(decideAsk({ ...askInput, lastAskedAt: hoursAgo(24) }), { ask: true });
  const never = { sampleRate: 0, minGapHours: 0 };
  assert.deepEqual(decideAsk({ ...askInput, settings: never, sample: 0 }), {
    ask: false,
    reason: "not-sampled",
  });
  assert.equal(askSample("thread", "U0ALICE"), askSample("thread", "U0ALICE"));
});

test("a scheduled report gets ten score buttons in its own thread", async () => {
  const bot = harness();
  assert.equal(await bot.deliver(), "asked-thread");
  assert.equal(bot.posts.length, 1);
  const [post] = bot.posts;
  assert.equal(post?.channel, CHANNEL);
  assert.equal(post?.thread_ts, THREAD_TS);
  assert.match(post?.text ?? "", /Grok Build, 2026-11-29 \(one full UTC day\)/);
  assert.match(post?.text ?? "", /Total spend: \$22\.15 across 9 turns and 5 sessions/);
  assert.match(post?.text ?? "", /Failed spend: \$10\.50 \(47\.4% of total\)/);
  assert.ok(post?.text.includes(`<${REPORT_URL}|Open the report>`));

  const buttons = post?.blocks.flatMap((block) => (block.type === "actions" ? block.elements : []));
  assert.deepEqual(
    buttons?.map((button) => scoreFromAction(button.action_id)),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  );
  assert.equal(scoreFromAction("feedback_score_0"), undefined);
  assert.equal(scoreFromAction("feedback_score_11"), undefined);
});

test("a business name cannot add Slack markup to the ask", () => {
  const headline = reportHeadline({ ...report, businessId: "<!channel>" }, REPORT_URL);
  assert.ok(headline.includes("&lt;!channel&gt;"));
  assert.ok(!headline.includes("<!channel>"));
});

test("a requester with a known Slack ID gets a direct message, anyone else the thread", async () => {
  const known = harness();
  assert.equal(await known.deliver({ auth: ALICE }), "asked-person");
  assert.equal(known.posts[0]?.channel, "U0ALICE");
  assert.equal(known.posts[0]?.thread_ts, undefined);

  const stranger = harness();
  const auth: AuthContext = { ...ALICE, principalId: "toString" };
  assert.equal(await stranger.deliver({ auth }), "asked-thread");
  assert.equal(await harness().deliver({ auth: null }), "asked-thread");
});

test("a person is asked once a day, and is not asked in the thread instead", async () => {
  const bot = harness();
  await bot.deliver({ auth: ALICE });
  bot.clock.now = new Date(NOW.getTime() + 23 * HOUR_MS);
  assert.equal(await bot.deliver({ auth: ALICE, threadTs: "2" }), "asked-recently");
  assert.equal(bot.posts.length, 1);
  bot.clock.now = new Date(NOW.getTime() + 24 * HOUR_MS);
  assert.equal(await bot.deliver({ auth: ALICE, threadTs: "3" }), "asked-person");
});

test("a daily run that starts a little early still asks, and a backfill does not", async () => {
  const bot = harness();
  await bot.deliver();
  assert.equal(await bot.deliver({ threadTs: "2" }), "asked-recently");
  bot.clock.now = new Date(NOW.getTime() + 24 * HOUR_MS - 5_000);
  assert.equal(await bot.deliver({ threadTs: "3" }), "asked-thread");
  bot.clock.now = new Date(NOW.getTime() + 72 * HOUR_MS);
  assert.equal(await bot.deliver({ threadTs: "3" }), "already-asked");
});

test("nobody is asked when feedback is off, clicks cannot arrive, or Slack fails", async () => {
  const off = harness({ enabled: false });
  assert.equal(await off.deliver(), "disabled");
  assert.equal(await off.feedback.reportReply(reply("Thanks")), false);

  const deaf = harness({}, { canReceiveAnswers: false });
  assert.equal(await deaf.deliver(), "cannot-receive-answers");

  const noLink = harness();
  noLink.failing.add("getPermalink");
  assert.equal(await noLink.deliver(), "failed");
  assert.equal(off.posts.length + deaf.posts.length + noLink.posts.length, 0);

  const failed = harness();
  failed.failing.add("postMessage");
  assert.equal(await failed.deliver(), "failed");
  failed.failing.clear();
  assert.equal(await failed.deliver(), "already-asked");
  assert.equal(failed.posts.length, 1);
});

test("each person in the thread gets one record, and only they see the confirmation", async () => {
  const bot = harness();
  await bot.deliver();
  await Promise.all([
    bot.feedback.scoreClicked(click(4, "U0SAM")),
    bot.feedback.scoreClicked(click(9, "U0KIM")),
  ]);
  await bot.feedback.scoreClicked(click(7, "U0SAM"));
  await bot.feedback.reportReply(reply("Feedback: show the week too"));
  assert.deepEqual(summary(bot.records), [
    {
      source: "slack_rating",
      person: "U0SAM",
      score: 7,
      comment: "show the week too",
      reaction: null,
    },
    { source: "slack_rating", person: "U0KIM", score: 9, comment: null, reaction: null },
  ]);
  assert.equal(bot.updates.length, 0);
  assert.deepEqual(bot.privateNotes.at(-1), {
    user: "U0SAM",
    text: "Saved your score of 7/10 and your comment. Thank you.",
  });
});

test("ordinary questions and reactions are stored apart from the rating", async () => {
  const bot = harness();
  await bot.deliver();
  await bot.feedback.scoreClicked(click(6, "U0SAM"));
  assert.equal(await bot.feedback.reportReply(reply("Why did agents spend so much?")), true);
  const reaction = { channelId: CHANNEL, threadTs: THREAD_TS, slackUserId: "U0SAM" };
  assert.equal(await bot.feedback.reportReaction({ ...reaction, reaction: "eyes" }), true);
  assert.deepEqual(summary(bot.records), [
    { source: "slack_rating", person: "U0SAM", score: 6, comment: null, reaction: null },
    {
      source: "report_reply",
      person: "U0SAM",
      score: null,
      comment: "Why did agents spend so much?",
      reaction: null,
    },
    { source: "report_reaction", person: "U0SAM", score: null, comment: null, reaction: "eyes" },
  ]);

  const elsewhere = { ...reply("Lunch?"), threadTs: "1700000000.000100" };
  assert.equal(await bot.feedback.reportReply(elsewhere), false);
  assert.equal(await bot.feedback.reportReaction({ ...elsewhere, reaction: "eyes" }), false);
  assert.equal(bot.records.size, 3);
});

test("only a reply that starts with feedback: is an answer", () => {
  assert.equal(commentFromReply("feedback: too long"), "too long");
  assert.equal(commentFromReply("<@U0BOT> Feedback:too long"), "too long");
  assert.equal(commentFromReply("Any feedback: yes or no?"), undefined);
});

test("a direct message takes a score, a thread reply and a loose reply for seven days", async () => {
  const bot = harness();
  await bot.deliver({ auth: ALICE });
  assert.equal(await bot.feedback.scoreClicked(click(8, "U0SAM", DM)), false);
  assert.equal(await bot.feedback.scoreClicked(click(8, "U0ALICE", DM)), true);
  assert.ok(bot.updates.at(-1)?.includes("Saved your score of 8/10."));
  assert.equal(await bot.feedback.directMessage(directMessage("Clear charts", "ask-1", "1")), true);
  assert.equal(await bot.feedback.directMessage(directMessage("Add a forecast", "2", "2")), true);
  assert.equal(await bot.feedback.directMessage(directMessage("Other thread", "9", "3")), false);
  bot.clock.now = new Date(NOW.getTime() + 7 * 24 * HOUR_MS + 1);
  assert.equal(await bot.feedback.directMessage(directMessage("Too late", "4", "4")), false);
  assert.deepEqual(summary(bot.records), [
    {
      source: "slack_rating",
      person: "U0ALICE",
      score: 8,
      comment: "Clear charts\n\nAdd a forecast",
      reaction: null,
    },
  ]);
});

test("a score is kept when the confirmation fails", async () => {
  const bot = harness();
  await bot.deliver();
  bot.failing.add("postEphemeral");
  assert.equal(await bot.feedback.scoreClicked(click(5, "U0SAM")), true);
  assert.equal(bot.records.size, 1);
});

test("comments lose secrets, emails and hidden characters", () => {
  const token = ["xoxb", "1234567890", "abcdefghij"].join("-");
  assert.equal(cleanComment(`use ${token}`), "use [REDACTED:slack-token]");
  assert.equal(cleanComment("ask sam@example.com"), "ask [REDACTED:email]");
  assert.equal(
    cleanComment("postgresql://reader:pw@db.example.com:5432/x"),
    "[REDACTED:database-url]",
  );
  assert.equal(cleanComment("a\u202eb\u0007c\r\nd"), "abc\nd");
  assert.equal(cleanComment("x".repeat(5_000)).length, 4_000);
});

test("delivery reports a finished thread once, and never a partial, repeated or file run", async () => {
  const store = new Map<string, JsonValue>();
  const delivered: IPostedReport[] = [];
  let uploads = 0;
  let failUpload = 6;
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("files.getUploadURLExternal")) {
      uploads += 1;
      const failed = uploads === failUpload;
      return Response.json({ ok: !failed, upload_url: "https://files.slack.com/u", file_id: "F1" });
    }
    return Response.json({ ok: true, ts: THREAD_TS });
  };
  const deliver = (env: NodeJS.ProcessEnv) =>
    deliverDailyReport({
      reportDate: "2026-11-29",
      env,
      fetchFn,
      files: { write: async () => {} },
      kv: {
        get: async (key) => store.get(key),
        put: async (key, value) => {
          store.set(key, structuredClone(value));
        },
      },
      onDelivered: async (posted) => {
        assert.ok(uploads >= SECTIONS.length);
        delivered.push(posted);
      },
    });

  await deliver({ ...slackEnv, FINOPS_ANALYSIS_BOT_DELIVERY: "file" });
  await assert.rejects(deliver(slackEnv));
  assert.equal(delivered.length, 0);

  failUpload = 0;
  await deliver(slackEnv);
  assert.equal((await deliver(slackEnv)).delivered, "deduped");
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]?.channelId, CHANNEL);
  assert.equal(delivered[0]?.threadTs, THREAD_TS);
  assert.equal(delivered[0]?.report.reportDate, "2026-11-29");
});

test("the export reads every page in time order and skips rows it does not know", async () => {
  const bot = harness();
  await bot.deliver();
  await bot.feedback.scoreClicked(click(3, "U0SAM"));
  bot.clock.now = new Date(NOW.getTime() - HOUR_MS);
  await bot.feedback.reportReply(reply("Earlier"));
  const [rating, earlier] = [...bot.records.values()];
  const pages = [
    { records: [{ data: rating }, { data: { schemaVersion: 99 } }], nextCursor: "2" },
    { records: [{ data: earlier }] },
  ];
  const records = await readFeedback(async ({ cursor }) => pages[cursor === "2" ? 1 : 0] ?? {
    records: [],
  });
  assert.deepEqual(records.map((record) => record.source), ["report_reply", "slack_rating"]);
  assert.equal(toJsonl(records).trim().split("\n").length, 2);
});

test("only a listed person can export, and bot messages are dropped", async () => {
  const uploads: unknown[] = [];
  const ctx = {
    host: {
      slack: { getClient: async () => ({ filesUploadV2: async (i: unknown) => uploads.push(i) }) },
    },
    artifacts: { page: async () => ({ records: [] }) },
  } as unknown as Parameters<typeof sendExport>[0];
  const message = {
    author: { userId: "U0ALICE", isBot: false },
    channelId: DM,
    threadTs: "1",
    ts: "1",
    text: " Export feedback ",
  };
  assert.deepEqual(feedbackSettings.exportUserIds, []);
  assert.equal(await sendExport(ctx, message), false);
  assert.equal(await sendExport(ctx, message, ["U0ALICE"]), true);
  assert.equal(await sendExport(ctx, { ...message, text: "hi" }, ["U0ALICE"]), false);
  assert.equal(uploads.length, 1);

  const store = async (): Promise<boolean> => true;
  assert.equal(await collectReply(message, store), true);
  const fromBot = { ...message, author: { userId: "U0BOT", isBot: true } };
  assert.equal(await collectReply(fromBot, store), false);
});

test("asking needs an app token locally and none on hosting", () => {
  assert.equal(canReceiveSlackEvents({}), false);
  assert.equal(canReceiveSlackEvents({ FINOPS_ANALYSIS_BOT_SLACK_APP_TOKEN: "xapp-test" }), true);
  assert.equal(canReceiveSlackEvents({ AGENT_SERVE_GENERATION: "1" }), true);
});

test("the model cannot reach feedback, and the app asks for the scopes the SDK requires", async () => {
  assert.equal(artifacts.agentTool, false);
  const manifest = z
    .object({ botScopes: z.array(z.string()) })
    .parse(JSON.parse(await readFile(join(projectRoot(), "slack-manifest.json"), "utf8")));
  const required = [
    "app_mentions:read",
    "assistant:write",
    "channels:history",
    "chat:write",
    "groups:history",
    "im:history",
    "reactions:read",
  ];
  assert.deepEqual(required.filter((scope) => !manifest.botScopes.includes(scope)), []);
  assert.match(await readAgentVersion(projectRoot()), /^0\.1\.0\+[0-9a-f]{12}$/);
});
