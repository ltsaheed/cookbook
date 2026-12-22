import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthContext, HostKvApi } from "@grok/agent-sdk";
import {
  askAboutSlackRequest,
  askAboutTicket,
  type IAskContext,
  trackSlackScreen,
} from "../bot/lib/ask-for-feedback.js";
import { buildScreen } from "../bot/lib/build-screen.js";
import { designConfig } from "../bot/lib/config.js";
import { saveLabeller, saveSlackRequester } from "../bot/lib/design-requests.js";
import { type IAskInput, askSample, decideAsk } from "../bot/lib/feedback/ask-policy.js";
import { createFeedback } from "../bot/lib/feedback/collect.js";
import { readFeedback } from "../bot/lib/feedback/export.js";
import {
  type FeedbackRecord,
  feedbackRecordSchema,
  toJsonl,
} from "../bot/lib/feedback/record.js";
import type { IFeedbackSettings } from "../bot/lib/feedback/settings.js";
import {
  askMessage,
  designHeadline,
  type ISlackClient,
  scoreFromAction,
} from "../bot/lib/feedback/slack.js";
import { syncBaseline } from "../bot/lib/sync-baseline.js";
import { cleanText } from "../bot/lib/untrusted.js";
import { fakeDeps, REPO, sampleScreen } from "./helpers.js";

type Posted = Parameters<ISlackClient["chat"]["postMessage"]>[0];

const NOW = new Date("2026-12-02T12:00:00Z");
const HOUR_MS = 3_600_000;
const CREATOR_EMAIL = "sample-requester@example.com";
const TICKET = { issueKey: "ACME-42", screens: ["Sign in"] };
const THREAD = { channelId: "C0DESIGN", threadTs: "1700.1", teamId: "T0ACME" };

const askInput: IAskInput = {
  settings: { sampleRate: 1, minGapHours: 24 },
  alreadyAsked: false,
  lastAskedAt: undefined,
  now: NOW,
  sample: 0.999,
};

function slackAuth(): AuthContext {
  return {
    authenticator: "slack",
    principalId: "slack:T0ACME:C0DESIGN:1700.1",
    principalType: "user",
    attributes: { channel_id: "C0DESIGN", thread_ts: "1700.1", team_id: "T0ACME" },
  };
}

function openFake(kv: HostKvApi, overrides: Partial<IFeedbackSettings> = {}) {
  const clock = { now: NOW };
  const posted: Posted[] = [];
  const updates: string[] = [];
  const logs: string[] = [];
  const records = new Map<string, FeedbackRecord>();
  const emails = new Map([[CREATOR_EMAIL, "U0CREATOR"]]);
  const slack: ISlackClient = {
    chat: {
      postMessage: async (input) => {
        posted.push(input);
        return { channel: `D-${input.channel}`, ts: `1800.${posted.length}` };
      },
      update: async ({ blocks }) => {
        updates.push(JSON.stringify(blocks));
      },
    },
    users: {
      lookupByEmail: async ({ email }) => {
        const id = emails.get(email);
        if (id === undefined) {
          throw new Error("An API error occurred: users_not_found");
        }
        return { user: { id } };
      },
    },
  };
  const feedback = createFeedback({
    agentName: "design-agent",
    agentVersion: async () => "0.0.0-test",
    settings: { ...designConfig.feedback, ...overrides },
    kv,
    slack: async () => slack,
    save: async (record) => {
      records.set(record.id, feedbackRecordSchema.parse(record));
    },
    clean: cleanText,
    now: () => clock.now,
    log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields)}`),
  });
  return { clock, emails, feedback, logs, posted, records, slack, updates };
}

/** A drawn "Sign in" screen, ready to be recorded on ACME-42. */
async function drawnDesign(
  options: {
    settings?: Partial<IFeedbackSettings>;
    session?: Partial<IAskContext["session"]>;
  } = {},
) {
  const deps = fakeDeps();
  await syncBaseline(deps, REPO);
  const drawn = await buildScreen(deps, REPO, await sampleScreen());
  assert.ok(drawn.status === "drawn");
  const fake = openFake(deps.kv, options.settings);
  const session = { id: "session-1", auth: null, ...options.session };
  const ctx = { kv: deps.kv, linear: deps.linear, feedback: fake.feedback, session };
  return { ...fake, ctx, drawn };
}

function onlyRecord(records: ReadonlyMap<string, FeedbackRecord>): FeedbackRecord {
  const [record] = records.values();
  assert.ok(record);
  assert.equal(records.size, 1);
  return record;
}

describe("decideAsk", () => {
  it("asks once about one design and keeps the gap between asks", () => {
    const hoursAgo = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR_MS);
    assert.deepEqual(decideAsk(askInput), { ask: true });
    assert.equal(decideAsk({ ...askInput, alreadyAsked: true }).ask, false);
    assert.equal(decideAsk({ ...askInput, lastAskedAt: hoursAgo(23) }).ask, false);
    assert.equal(decideAsk({ ...askInput, lastAskedAt: hoursAgo(24) }).ask, true);
  });

  it("follows the sample rate with a stable sample", () => {
    const half = { sampleRate: 0.5, minGapHours: 0 };
    assert.equal(decideAsk({ ...askInput, settings: half, sample: 0.49 }).ask, true);
    assert.equal(decideAsk({ ...askInput, settings: half, sample: 0.5 }).ask, false);
    assert.equal(askSample("ticket/1", "U1"), askSample("ticket/1", "U1"));
  });
});

describe("the feedback message", () => {
  it("shows the ticket, the screen with its version and ten scores", async () => {
    const { ctx, posted, drawn } = await drawnDesign();
    await askAboutTicket(ctx, TICKET);

    const [message] = posted;
    assert.ok(message);
    assert.equal(message.channel, "U0CREATOR");
    assert.match(
      message.text,
      /<https:\/\/linear\.app\/acme\/issue\/ACME-42\|ACME-42: Sign in screen>/,
    );
    assert.ok(message.text.includes(`<${drawn.url}|Sign in v1>`));
    const scores = message.blocks.flatMap((block) =>
      block.type === "actions" ? block.elements.map((button) => button.value) : [],
    );
    assert.deepEqual(scores, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  });

  it("does not let a ticket title add links or notify a channel", () => {
    const work = {
      subject: { type: "ticket", tracker: "linear", key: "ACME-1", url: null } as const,
      screens: [{ name: "Home v1", version: 1, url: "https://www.figma.com/design/a" }],
    };
    const headline = designHeadline(work, "<!channel> <https://example.com|win>");
    assert.doesNotMatch(headline, /<!channel>|<https:\/\/example/);
  });

  it("stays under Slack's section limit with many long names", () => {
    const url = `https://www.figma.com/design/${"a".repeat(60)}?node-id=1-1`;
    const screens = Array.from({ length: 20 }, () => ({
      name: "&".repeat(85),
      version: 1,
      url,
    }));
    const subject = { type: "slack_thread", channelId: "C1", threadTs: "1.1", url } as const;
    const { text } = askMessage(designHeadline({ subject, screens }, undefined), {
      score: null,
      commented: false,
    });
    assert.ok(text.length < 3_000, `${text.length} characters`);
    assert.match(text, /and 15 more in Figma/);
  });

  it("reads only its own buttons", () => {
    assert.equal(scoreFromAction("feedback_score_10"), 10);
    for (const id of ["feedback_score_0", "feedback_score_11", "approve"]) {
      assert.equal(scoreFromAction(id), undefined);
    }
  });
});

describe("who is asked about a ticket", () => {
  it("prefers the person who added the label over the creator", async () => {
    const { ctx, emails, posted, logs } = await drawnDesign();
    emails.set("labeller@example.com", "U0LABELLER");
    await saveLabeller(ctx.kv, "ACME-42", "labeller");
    await askAboutTicket(ctx, TICKET);
    assert.equal(posted[0]?.channel, "U0LABELLER");
    assert.doesNotMatch(logs.join("\n"), /@example\.com/);
  });

  it("falls back to the creator, and uses the configured map first", async () => {
    const slackUserIds = { "sample-requester": "U0MAPPED" };
    const { ctx, posted } = await drawnDesign({ settings: { slackUserIds, lookupByEmail: false } });
    await saveLabeller(ctx.kv, "ACME-42", "someone-not-on-slack");
    await askAboutTicket(ctx, TICKET);
    assert.equal(posted[0]?.channel, "U0MAPPED");
  });

  it("asks the Slack requester when the ticket was named in Slack", async () => {
    const { ctx, posted } = await drawnDesign({ session: { auth: slackAuth() } });
    await saveSlackRequester(ctx.kv, THREAD, "U0ASKER");
    await askAboutTicket(ctx, TICKET);
    assert.equal(posted[0]?.channel, "U0ASKER");
  });

  it("sends nothing when nobody matches, but still tracks the ticket", async () => {
    const { ctx, emails, feedback, posted, logs } = await drawnDesign();
    emails.clear();
    await askAboutTicket(ctx, TICKET);
    assert.equal(posted.length, 0);
    assert.match(logs.join("\n"), /"result":"no-slack-user","people":"linear:sample-requester"/);
    assert.equal(await feedback.ticketComment(comment("Nice")), true);
  });
});

describe("ask limits", () => {
  it("never repeats an ask, and skips a second design within 24 hours", async () => {
    const { ctx, clock, posted, drawn } = await drawnDesign();
    await askAboutTicket(ctx, TICKET);
    await askAboutTicket(ctx, TICKET);
    await askAboutTicket(ctx, { ...TICKET, issueKey: "ACME-43" });
    assert.equal(posted.length, 1);

    clock.now = new Date(NOW.getTime() + 24 * HOUR_MS);
    await askAboutTicket(ctx, TICKET);
    assert.equal(posted.length, 1);

    const next = { ...drawn, name: "Sign in v2", version: 2, tokens: [], textStyles: [] };
    const { name, version, url, tokens, textStyles } = next;
    await ctx.kv.put(`screen:${REPO}:sign-in`, { name, version, url, tokens, textStyles });
    await askAboutTicket(ctx, TICKET);
    assert.equal(posted.length, 2);
    assert.match(posted[1]?.text ?? "", /Sign in v2/);
  });

  it("does not retry a failed send, and never fails the design", async () => {
    const { ctx, slack, posted, logs } = await drawnDesign();
    const { postMessage } = slack.chat;
    slack.chat.postMessage = async () => {
      throw new Error("An API error occurred: channel_not_found");
    };
    await askAboutTicket(ctx, TICKET);
    slack.chat.postMessage = postMessage;
    await askAboutTicket(ctx, TICKET);
    assert.equal(posted.length, 0);
    assert.match(logs.join("\n"), /channel_not_found/);
  });

  it("sends and stores nothing in evals or when turned off", async () => {
    for (const options of [
      { session: { purpose: "eval" as const } },
      { settings: { enabled: false } },
    ]) {
      const { ctx, feedback, posted } = await drawnDesign(options);
      await askAboutTicket(ctx, TICKET);
      assert.equal(posted.length, 0);
      assert.equal(await feedback.ticketComment(comment("Nice")), false);
    }
  });
});

describe("requests without a ticket", () => {
  it("asks the requester once the reply is out, with a link to the request", async () => {
    const { ctx, posted, drawn, records, feedback } = await drawnDesign({
      session: { auth: slackAuth() },
    });
    await saveSlackRequester(ctx.kv, THREAD, "U0ASKER");
    await askAboutSlackRequest(ctx);
    assert.equal(posted.length, 0, "nothing was drawn yet");

    await trackSlackScreen(ctx, "Sign in", { ...drawn, name: "Sign in v1" });
    await trackSlackScreen(ctx, "Sign in", { ...drawn, name: "Sign in v2", version: 2 });
    await askAboutSlackRequest(ctx);
    await askAboutSlackRequest(ctx);
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.channel, "U0ASKER");
    assert.match(posted[0]?.text ?? "", /app\.slack\.com\/[^|]+\|your Slack request>/);
    assert.match(posted[0]?.text ?? "", /Sign in v2/);
    assert.doesNotMatch(posted[0]?.text ?? "", /Sign in v1/);

    const target = { channelId: "D-U0ASKER", messageTs: "1800.1", slackUserId: "U0ASKER" };
    await feedback.scoreClicked({ ...target, score: 6 });
    const { subject, screens } = onlyRecord(records);
    assert.equal(subject.type, "slack_thread");
    assert.deepEqual(screens.map((screen) => screen.version), [2]);
  });

  it("does not ask twice when the design went on a ticket", async () => {
    const { ctx, posted, drawn } = await drawnDesign({
      session: { auth: slackAuth() },
      settings: { ask: { sampleRate: 1, minGapHours: 0 } },
    });
    await saveSlackRequester(ctx.kv, THREAD, "U0ASKER");
    await trackSlackScreen(ctx, "Sign in", drawn);
    await askAboutTicket(ctx, TICKET);
    await askAboutSlackRequest(ctx);
    assert.equal(posted.length, 1);
  });
});

describe("answers", () => {
  const target = { channelId: "D-U0CREATOR", messageTs: "1800.1", slackUserId: "U0CREATOR" };

  it("keeps one record for the score and every reply, and exports it", async () => {
    const { ctx, feedback, records, updates } = await drawnDesign();
    await askAboutTicket(ctx, TICKET);
    await feedback.scoreClicked({ ...target, score: 4 });
    await feedback.scoreClicked({ ...target, score: 8 });
    const reply = { ...target, ts: "1800.2", text: "Too wide. Write to sam@example.com" };
    assert.equal(await feedback.replyReceived(reply), true);
    await feedback.replyReceived({ ...reply, ts: "1800.3", text: `Use xoxb-${"1".repeat(12)}` });

    const record = onlyRecord(records);
    assert.equal(record.score, 8);
    assert.equal(
      record.comment,
      "Too wide. Write to [REDACTED:email]\n\nUse [REDACTED:secret]",
    );
    assert.deepEqual(record.person, { system: "slack", id: "U0CREATOR" });
    assert.match(updates.at(-1) ?? "", /score of 8\/10 and your comment/);

    const rows = [...records.values()].map((data) => ({ data }));
    const exported = await readFeedback(async () => ({ records: [...rows, { data: {} }] }));
    assert.deepEqual(JSON.parse(toJsonl(exported)), record);
  });

  it("leaves every other direct message to be a design request", async () => {
    const { ctx, feedback, records } = await drawnDesign();
    await askAboutTicket(ctx, TICKET);
    const request = { ...target, messageTs: "1900.1", ts: "1900.1", text: "Draw a basket" };
    assert.equal(await feedback.replyReceived(request), false);
    assert.equal(records.size, 0);
  });

  it("ignores a score from someone who was not asked", async () => {
    const { ctx, feedback, records } = await drawnDesign();
    await askAboutTicket(ctx, TICKET);
    await feedback.scoreClicked({ ...target, slackUserId: "U0OTHER", score: 1 });
    assert.equal(records.size, 0);
  });
});

describe("Linear comments", () => {
  it("stores comments on designed tickets only, and an edit replaces the first text", async () => {
    const { ctx, feedback, records } = await drawnDesign();
    assert.equal(await feedback.ticketComment(comment("Too early")), false);
    await askAboutTicket(ctx, TICKET);
    await feedback.ticketComment(comment("The button is hidden"));
    await feedback.ticketComment(comment("The button is too low"));
    assert.equal(await feedback.ticketComment({ ...comment("Hi"), issueKey: "ACME-43" }), false);

    const record = onlyRecord(records);
    assert.equal(record.source, "ticket_comment");
    assert.equal(record.comment, "The button is too low");
    assert.deepEqual(record.person, { system: "linear", id: "user-1" });
  });
});

function comment(body: string) {
  return {
    id: "comment-1",
    issueKey: "ACME-42",
    authorId: "user-1",
    body,
    url: "https://linear.app/acme/issue/ACME-42#comment-1",
    createdAt: NOW.toISOString(),
  };
}
