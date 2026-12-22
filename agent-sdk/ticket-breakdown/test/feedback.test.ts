import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { HostKvApi } from "@grok/agent-sdk";
import {
  type Breakdown,
  breakdownSchema,
  recordBreakdown,
  takeBreakdown,
} from "../bot/lib/breakdown.js";
import { agentConfig } from "../bot/lib/config.js";
import { type IAskInput, askSample, decideAsk } from "../bot/lib/feedback/ask-policy.js";
import type { IFeedbackSettings } from "../bot/lib/feedback/collect.js";
import { readFeedback } from "../bot/lib/feedback/export.js";
import {
  type FeedbackRecord,
  feedbackRecordSchema,
  toJsonl,
} from "../bot/lib/feedback/record.js";
import { askMessage, scoreFromAction } from "../bot/lib/feedback/slack.js";
import { readAgentVersion } from "../bot/lib/feedback/version.js";
import { requesterOf } from "../bot/lib/feedback-setup.js";
import { type IJiraTicket, jiraReader } from "../bot/lib/jira.js";
import { cleanUntrusted } from "../bot/lib/redact.js";
import { FakeFeedback } from "./fake-feedback.js";

type StoredValue = Parameters<HostKvApi["put"]>[1];

const PROJECT_DIR = join(import.meta.dirname, "..");
const NOW = new Date("2026-12-02T12:00:00Z");
const DAY_MS = 86_400_000;

const BREAKDOWN: Breakdown = {
  parent: { key: "ACME-42", title: "Guest checkout" },
  tickets: [
    { title: "Pay as a guest" },
    { title: "Email the receipt" },
    { title: "Save the address", key: "ACME-43" },
  ],
};

const TICKET: IJiraTicket = {
  title: "Guest checkout",
  siteUrl: "https://acme.example.com",
  assignee: { id: "jira-assignee", email: "assignee@example.com" },
  reporter: { id: "jira-reporter", email: "reporter@example.com" },
};

const DELIVERY = {
  sessionId: "session-1",
  requester: { id: "requester@example.com", email: "requester@example.com" },
  breakdown: BREAKDOWN,
};

function setUp(overrides: Partial<IFeedbackSettings> = {}, ticket: IJiraTicket = TICKET) {
  const clock = { now: NOW };
  const settings = { ...agentConfig.feedback, ...overrides };
  const fake = new FakeFeedback({ settings, now: () => clock.now, ticket });
  fake.slackUsersByEmail.set("requester@example.com", "U0REQUESTER");
  fake.slackUsersByEmail.set("assignee@example.com", "U0ASSIGNEE");
  fake.slackUsersByEmail.set("reporter@example.com", "U0REPORTER");
  return { fake, clock };
}

function bySource(fake: FakeFeedback, source: FeedbackRecord["source"]): FeedbackRecord[] {
  return [...fake.records.values()]
    .map((record) => feedbackRecordSchema.parse(record))
    .filter((record) => record.source === source);
}

const askInput: IAskInput = {
  settings: { sampleRate: 1, minGapHours: 24 },
  alreadyAsked: false,
  lastAskedAt: undefined,
  now: NOW,
  sample: 0.999,
};

test("decideAsk asks once per breakdown, keeps the gap and follows the sample rate", () => {
  const hoursAgo = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000);
  assert.deepEqual(decideAsk(askInput), { ask: true });
  assert.deepEqual(decideAsk({ ...askInput, alreadyAsked: true }), {
    ask: false,
    reason: "already-asked",
  });
  assert.deepEqual(decideAsk({ ...askInput, lastAskedAt: hoursAgo(23) }), {
    ask: false,
    reason: "asked-recently",
  });
  assert.equal(decideAsk({ ...askInput, lastAskedAt: hoursAgo(24) }).ask, true);

  const half = { sampleRate: 0.5, minGapHours: 0 };
  assert.equal(decideAsk({ ...askInput, settings: half, sample: 0.49 }).ask, true);
  assert.deepEqual(decideAsk({ ...askInput, settings: half, sample: 0.5 }), {
    ask: false,
    reason: "not-sampled",
  });
  assert.equal(askSample("ACME-1/s", "U1"), askSample("ACME-1/s", "U1"));
});

test("the requester is sent the parent, every ticket and ten score buttons", async () => {
  const { fake } = setUp();
  assert.equal(await fake.feedback.breakdownDelivered(DELIVERY), "asked");

  const message = fake.posted[0];
  assert.equal(fake.posted.length, 1);
  assert.equal(message?.channel, "U0REQUESTER");
  assert.equal(
    message?.text,
    [
      "The ticket breakdown agent split " +
        "<https://acme.example.com/browse/ACME-42|ACME-42: Guest checkout> into 3 tickets:",
      "• Pay as a guest (new)",
      "• Email the receipt (new)",
      "• <https://acme.example.com/browse/ACME-43|ACME-43: Save the address>",
      "How good a job did it do, out of 10?",
      "Pick a score, then reply in this thread with what it could have done better.",
    ].join("\n"),
  );
  const buttons = message?.blocks.flatMap((block) =>
    block.type === "actions" ? block.elements.map((button) => button.value) : [],
  );
  assert.deepEqual(buttons, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  assert.ok(!fake.logs.join("\n").includes("@example.com"));
});

test("without a known requester, the assignee is asked, then the reporter", async () => {
  const local = { ...DELIVERY, requester: { id: "local", email: undefined } };

  const assigned = setUp();
  await assigned.fake.feedback.breakdownDelivered(local);
  assert.equal(assigned.fake.posted[0]?.channel, "U0ASSIGNEE");

  const unassigned = setUp({}, { ...TICKET, assignee: undefined });
  await unassigned.fake.feedback.breakdownDelivered(local);
  assert.equal(unassigned.fake.posted[0]?.channel, "U0REPORTER");

  const mapped = setUp({ slackUserIds: { local: "U0MAPPED" } });
  await mapped.fake.feedback.breakdownDelivered(local);
  assert.equal(mapped.fake.posted[0]?.channel, "U0MAPPED");

  const nobody = setUp({ lookupByEmail: false });
  assert.equal(await nobody.fake.feedback.breakdownDelivered(local), "no-slack-user");
  assert.equal(nobody.fake.posted.length, 0);
});

test("one person is asked once per breakdown and at most once a day", async () => {
  const { fake, clock } = setUp();
  const next = { ...DELIVERY, sessionId: "session-2" };
  assert.equal(await fake.feedback.breakdownDelivered(DELIVERY), "asked");
  assert.equal(await fake.feedback.breakdownDelivered(DELIVERY), "already-asked");
  assert.equal(await fake.feedback.breakdownDelivered(next), "asked-recently");
  assert.equal(fake.posted.length, 1);

  clock.now = new Date(NOW.getTime() + DAY_MS);
  assert.equal(await fake.feedback.breakdownDelivered(next), "asked");
});

test("the requester is still asked when Jira cannot be read, without links", async () => {
  const { fake } = setUp();
  fake.jiraError = new Error("Jira is down");
  assert.equal(await fake.feedback.breakdownDelivered(DELIVERY), "asked");
  assert.match(fake.posted[0]?.text ?? "", /split ACME-42: Guest checkout into 3 tickets/);
  assert.ok(!fake.posted[0]?.text.includes("https://"));
});

test("a failed send is not retried", async () => {
  const { fake } = setUp();
  fake.postError = new Error("An API error occurred: channel_not_found");
  assert.equal(await fake.feedback.breakdownDelivered(DELIVERY), "failed");
  fake.postError = undefined;
  assert.equal(await fake.feedback.breakdownDelivered(DELIVERY), "already-asked");
});

test("a score and thread replies form one record, and other messages are ignored", async () => {
  const { fake } = setUp();
  await fake.feedback.breakdownDelivered(DELIVERY);
  const target = {
    channelId: "D-U0REQUESTER",
    messageTs: fake.posted[0]?.ts ?? "",
    slackUserId: "U0REQUESTER",
  };
  const stranger = { ...target, slackUserId: "U0OTHER", score: 1 };
  assert.equal(await fake.feedback.scoreClicked(stranger), false);
  assert.equal(await fake.feedback.scoreClicked({ ...target, score: 6 }), true);
  assert.equal(await fake.feedback.scoreClicked({ ...target, score: 7 }), true);

  const reply = { channelId: target.channelId, slackUserId: target.slackUserId };
  const first = { ...reply, threadTs: target.messageTs, ts: "2.1", text: "Split the second one." };
  assert.equal(await fake.feedback.replyReceived(first), true);
  assert.equal(await fake.feedback.replyReceived(first), true);
  const contact = { ...first, ts: "2.2", text: "Ask me at sam@example.com" };
  assert.equal(await fake.feedback.replyReceived(contact), true);

  const request = { ...reply, threadTs: "2.3", ts: "2.3", text: "Break down ACME-50" };
  assert.equal(await fake.feedback.replyReceived(request), false);

  assert.equal(fake.records.size, 1);
  const record = bySource(fake, "slack_rating")[0];
  assert.equal(record?.score, 7);
  assert.equal(record?.comment, "Split the second one.\n\nAsk me at [REDACTED:email]");
  assert.equal(record?.subject.key, "ACME-42");
  assert.equal(record?.tickets.length, 3);
  assert.match(JSON.stringify(fake.updates.at(-1)?.blocks), /Saved your score of 7\/10/);
});

test("only the ten score buttons are read as scores", () => {
  assert.equal(scoreFromAction("feedback_score_10"), 10);
  assert.equal(scoreFromAction("feedback_score_0"), undefined);
  assert.equal(scoreFromAction("feedback_score_11"), undefined);
  assert.equal(scoreFromAction("approve"), undefined);
});

test("titles cannot add mentions or links, and long lists stay within Slack's limit", () => {
  const tickets = Array.from({ length: 40 }, () => ({
    title: `<!channel> & ${"long ".repeat(60)}`,
    key: null,
    url: null,
  }));
  const subject = { type: "ticket", tracker: "jira", key: "ACME-42", url: null } as const;
  const work = { subject, title: "<@U1>", tickets };
  const { text, blocks } = askMessage(work, { score: null, commented: false });

  assert.ok(!text.includes("<"));
  assert.match(text, /&lt;!channel&gt; &amp; long/);
  assert.equal(text.match(/•/g)?.length, 40);
  for (const block of blocks) {
    assert.ok(block.type !== "section" || block.text.text.length <= 3_000);
  }
});

test("Jira comments made after delivery are stored once", async () => {
  const { fake, clock } = setUp();
  await fake.feedback.breakdownDelivered(DELIVERY);
  const comment = { authorId: "jira-sam", createdAt: new Date(NOW.getTime() + 1_000) };
  fake.activity = {
    children: [],
    comments: [
      { ...comment, id: "1", text: "Before", createdAt: new Date(NOW.getTime() - 1_000) },
      { ...comment, id: "2", text: "Too many tickets." },
    ],
  };
  clock.now = new Date(NOW.getTime() + DAY_MS);
  await fake.feedback.checkJira();
  await fake.feedback.checkJira();

  const stored = bySource(fake, "ticket_comment");
  assert.deepEqual(
    stored.map((record) => [record.person?.id, record.comment, record.score]),
    [["jira-sam", "Too many tickets.", null]],
  );
  assert.equal(
    stored[0]?.url,
    "https://acme.example.com/browse/ACME-42?focusedCommentId=2",
  );
});

test("the outcome says which suggested tickets were created", async () => {
  const { fake } = setUp();
  await fake.feedback.breakdownDelivered(DELIVERY);
  await fake.feedback.checkJira();
  assert.equal(fake.records.size, 0);

  fake.activity = { children: [{ key: "ACME-60", title: "pay as a  guest" }], comments: [] };
  await fake.feedback.checkJira();
  const [some] = bySource(fake, "ticket_outcome");
  assert.equal(some?.outcome, "some_created");
  assert.deepEqual(some?.tickets[0], {
    title: "Pay as a guest",
    key: "ACME-60",
    url: "https://acme.example.com/browse/ACME-60",
  });

  fake.activity.children.push({ key: "ACME-61", title: "Email the receipt" });
  await fake.feedback.checkJira();
  assert.deepEqual(
    bySource(fake, "ticket_outcome").map((record) => record.outcome),
    ["all_created"],
  );
});

test("Jira is checked until the window ends, then nothing created is recorded", async () => {
  const { fake, clock } = setUp();
  await fake.feedback.breakdownDelivered(DELIVERY);
  clock.now = new Date(NOW.getTime() + agentConfig.feedback.watchJiraDays * DAY_MS);
  await fake.feedback.checkJira();
  await fake.feedback.checkJira();
  assert.deepEqual(fake.activityReads, ["ACME-42"]);
  assert.equal(bySource(fake, "ticket_outcome")[0]?.outcome, "none_created");
});

test("turning feedback off sends, reads and stores nothing", async () => {
  const { fake } = setUp({ enabled: false });
  assert.equal(await fake.feedback.breakdownDelivered(DELIVERY), "disabled");
  await fake.feedback.checkJira();
  assert.deepEqual([fake.posted.length, fake.activityReads.length, fake.records.size], [0, 0, 0]);
});

test("the Jira reader handles both list shapes, several sites, documents and apps", async () => {
  const calls: string[] = [];
  const author = { accountId: "jira-sam", accountType: "atlassian" };
  const created = "2026-12-03T09:00:00.000+0000";
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "Too big." }] };
  const issue = {
    key: "ACME-42",
    fields: {
      comment: {
        comments: [
          { id: "1", author, body: { type: "doc", content: [paragraph] }, created },
          { id: "2", author, body: "Fine.", created },
          { id: "3", author: { ...author, accountType: "app" }, body: "Automated", created },
        ],
      },
    },
  };
  const answer = (tool: string, args: Record<string, unknown> = {}): unknown => {
    if (tool === "getAccessibleAtlassianResources") {
      return [
        { id: "other", url: "https://other.example.com" },
        { id: "acme", url: "https://acme.example.com" },
      ];
    }
    if (tool === "getJiraIssue") {
      return args.cloudId === "acme" ? { issues: { nodes: [issue] } } : { errorMessages: [] };
    }
    return { issues: [{ key: "ACME-60", fields: { summary: "Pay as a guest" } }] };
  };
  const reader = jiraReader({
    async callTool(connection, tool, args) {
      calls.push(`${connection}.${tool}`);
      return { content: [{ type: "text", text: JSON.stringify(answer(tool, args)) }] };
    },
  });

  const activity = await reader.readActivity("ACME-42");
  assert.deepEqual(activity.children, [{ key: "ACME-60", title: "Pay as a guest" }]);
  assert.deepEqual(
    activity.comments.map((comment) => comment.text.trim()),
    ["Too big.", "Fine."],
  );
  assert.deepEqual(calls, [
    "tracker.getAccessibleAtlassianResources",
    "tracker.getJiraIssue",
    "tracker.getJiraIssue",
    "tracker.searchJiraIssuesUsingJql",
  ]);
});

test("a recorded breakdown is taken once, and its keys must be Jira keys", async () => {
  const values = new Map<string, StoredValue>();
  const kv = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: StoredValue) => {
      values.set(key, value);
    },
    delete: async (key: string) => {
      values.delete(key);
    },
  };
  await recordBreakdown(kv, "session-1", BREAKDOWN);
  assert.equal(await takeBreakdown(kv, "session-2"), undefined);
  assert.deepEqual(await takeBreakdown(kv, "session-1"), BREAKDOWN);
  assert.equal(await takeBreakdown(kv, "session-1"), undefined);

  const parent = { key: 'ACME-1" OR key = "X-1', title: "x" };
  assert.equal(breakdownSchema.safeParse({ ...BREAKDOWN, parent }).success, false);
});

test("a requester's email is used only when the ID is one", () => {
  const auth = { authenticator: "test", principalType: "user" } as const;
  assert.deepEqual(requesterOf({ ...auth, principalId: "local" }), {
    id: "local",
    email: undefined,
  });
  assert.equal(requesterOf({ ...auth, principalId: "a@example.com" })?.email, "a@example.com");
  assert.equal(requesterOf(null), undefined);
});

test("secrets and invisible characters are removed from comments", () => {
  assert.equal(cleanUntrusted(`a\u200bb ghp_${"a".repeat(36)}`), "ab [REDACTED:github-token]");
  assert.equal(cleanUntrusted(`ATATT${"b".repeat(30)}`), "[REDACTED:atlassian-token]");
});

test("the export walks every page, sorts by time and skips unknown rows", async () => {
  const { fake } = setUp();
  await fake.feedback.breakdownDelivered(DELIVERY);
  await fake.feedback.scoreClicked({
    channelId: "D-U0REQUESTER",
    messageTs: fake.posted[0]?.ts ?? "",
    slackUserId: "U0REQUESTER",
    score: 8,
  });
  const [later] = bySource(fake, "slack_rating");
  assert.ok(later);
  const earlier = { ...later, id: "earlier", createdAt: "2026-12-01T00:00:00Z" };
  const records = await readFeedback(async ({ cursor }) =>
    cursor === undefined
      ? { records: [{ data: later }, { data: { bad: true } }], nextCursor: "2" }
      : { records: [{ data: earlier }] },
  );
  assert.deepEqual(records, [earlier, later]);
  assert.equal(toJsonl(records).trimEnd().split("\n").length, 2);
});

test("the agent version is the package version plus a hash of bot/", async () => {
  assert.match(await readAgentVersion(PROJECT_DIR), /^\d+\.\d+\.\d+\+[0-9a-f]{12}$/);
});
