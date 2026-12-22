import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { feedbackSettings } from "../bot/lib/config.js";
import { askSample, decideAsk, type IAskInput } from "../bot/lib/feedback/ask-policy.js";
import type { IFeedbackSettings, IFeedbackSource } from "../bot/lib/feedback/collect.js";
import { readFeedback } from "../bot/lib/feedback/export.js";
import {
  parseGitHubFeedback,
  parsePullTickets,
  pullFromUrl,
} from "../bot/lib/feedback/github-events.js";
import { askHeadline } from "../bot/lib/feedback/headline.js";
import { type FeedbackRecord, feedbackRecordSchema, toJsonl } from "../bot/lib/feedback/record.js";
import { scoreFromAction } from "../bot/lib/feedback/slack.js";
import { readAgentVersion } from "../bot/lib/feedback/version.js";
import { commitEmails } from "../bot/lib/github.js";
import { humanTicketComments, trackBuild } from "../bot/lib/track-build.js";
import type { ActuateResult, LabelChange } from "../bot/lib/types.js";
import { FakeFeedback, readOnlyLinear } from "./fake-feedback.js";

const PROJECT_DIR = join(import.meta.dirname, "..");
const TRACKER = { kind: "linear", readConnection: "tracker", writeConnection: "writes" } as const;
const TICKET_URL = "https://linear.app/acme/issue/ACME-42/add-retry-to-webhook";
const PULL_URL = "https://github.com/acme/checkout/pull/101";
const HOUR_MS = 3_600_000;

const ACTED: ActuateResult = {
  status: "acted",
  labels: [],
  commented: false,
  pullRequestLink: "skipped",
};
const ALICE_COMMIT = {
  author: { login: "alice" },
  commit: { author: { email: "alice@example.com" } },
};

function settings(overrides: Partial<IFeedbackSettings> = {}): IFeedbackSettings {
  return { ...feedbackSettings, slackUserIds: { alice: "U0ALICE" }, ...overrides };
}

async function step(
  fake: FakeFeedback,
  change: LabelChange,
  overrides: { result?: ActuateResult; key?: string; pullRequestUrl?: string } = {},
): Promise<void> {
  const key = overrides.key ?? "ACME-42";
  await trackBuild({
    feedback: fake.feedback,
    mcp: readOnlyLinear({
      issue: { title: "Add retry to webhook", url: TICKET_URL.replace("ACME-42", key) },
    }),
    tracker: TRACKER,
    change,
    result: overrides.result ?? ACTED,
    issueKey: key,
    sessionId: "session-1",
    pullRequestUrl: overrides.pullRequestUrl,
  });
}

async function claimed(overrides: Partial<IFeedbackSettings> = {}): Promise<FakeFeedback> {
  const fake = new FakeFeedback(settings(overrides));
  await step(fake, { action: "claim" });
  return fake;
}

async function webhook(name: string): Promise<Record<string, unknown>> {
  const file = join(PROJECT_DIR, "fixtures", "github", `${name}.json`);
  return JSON.parse(await readFile(file, "utf8"));
}

/** The sample "pull request closed" event, with some of its pull request fields replaced. */
async function closed(pull: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const payload = await webhook("pull_request.closed.merged");
  return { ...payload, pull_request: { ...Object(payload.pull_request), ...pull } };
}

/** What the GitHub channel does with one delivery. */
async function deliver(
  fake: FakeFeedback,
  event: string,
  payload: Record<string, unknown>,
  source: Partial<IFeedbackSource> = {},
): Promise<boolean> {
  const linked = event === "pull_request" ? parsePullTickets(payload) : undefined;
  if (linked !== undefined) {
    await fake.feedback.pullLinked(linked.subject, linked.ticketKeys);
  }
  const item = parseGitHubFeedback(event, payload);
  if (item === undefined) {
    return false;
  }
  return fake.feedback.gitHubItem(item, {
    ownLogin: async () => null,
    emails: async () => [],
    comment: async () => {
      throw new Error("unexpected comment");
    },
    ticketComments: async () => [],
    ...source,
  });
}

function records(fake: FakeFeedback, source: FeedbackRecord["source"]): FeedbackRecord[] {
  return [...fake.records.values()]
    .map((record) => feedbackRecordSchema.parse(record))
    .filter((record) => record.source === source);
}

describe("the ask", () => {
  it("shows the ticket, the pull request, its outcome and ten scores", async () => {
    const fake = await claimed();
    await deliver(fake, "pull_request", await closed());

    assert.equal(fake.posted.length, 1);
    const [message] = fake.posted;
    assert.equal(message?.channel, "U0ALICE");
    assert.deepEqual(message?.text.split("\n"), [
      "The ticket builder agent planned this ticket, and its pull request is now closed.",
      `*Ticket:* <${TICKET_URL}|ACME-42: Add retry to webhook>`,
      `*Pull request:* <${PULL_URL}|acme/checkout#101: Retry failed webhooks>`,
      "*Outcome:* Merged",
      "How good a job did it do, out of 10?",
      "Pick a score, then reply in this thread with what it could have done better.",
    ]);
    const scores = message?.blocks.flatMap((block) =>
      block.type === "actions" ? block.elements.map((button) => button.value) : [],
    );
    assert.deepEqual(scores, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    assert.equal(records(fake, "pr_outcome")[0]?.outcome, "merged");
  });

  it("says when the pull request closed without merging", async () => {
    const fake = await claimed();
    await deliver(fake, "pull_request", await closed({ merged: false }));
    assert.match(fake.posted[0]?.text ?? "", /\*Outcome:\* Closed without merging/);
    assert.equal(records(fake, "pr_outcome")[0]?.outcome, "closed_unmerged");
  });

  it("escapes and shortens titles", () => {
    const ticket = { type: "ticket", tracker: "linear", key: "ACME-42", url: TICKET_URL } as const;
    const subject = pullFromUrl(PULL_URL);
    assert.ok(subject);
    const text = askHeadline(
      { ticket: { ...ticket, title: "<!channel> & <https://evil.example|x>" }, subject },
      { pullTitle: "a".repeat(200), merged: true },
    );
    assert.match(text, /ACME-42: &lt;!channel&gt; &amp; &lt;https:\/\/evil\.example\|x&gt;>/);
    assert.ok(text.includes(`#101: ${"a".repeat(150)}...>`));
    assert.ok(!text.includes("<!channel>"));
  });

  it("is sent once per pull request, and once per person in 24 hours", async () => {
    const fake = await claimed();
    await step(fake, { action: "claim" }, { key: "ACME-43" });
    await deliver(fake, "pull_request", await closed());
    await deliver(fake, "pull_request", await closed());

    const second = { number: 102, head: { ref: "acme-43" } };
    await deliver(fake, "pull_request", await closed(second));
    assert.equal(fake.posted.length, 1);
    assert.match(fake.logs.at(-1) ?? "", /asked-recently/);

    fake.now = new Date(fake.now.getTime() + 25 * HOUR_MS);
    await deliver(fake, "pull_request", await closed());
    assert.equal(fake.posted.length, 1);
    await deliver(fake, "pull_request", await closed({ number: 103, head: { ref: "acme-43" } }));
    assert.equal(fake.posted.length, 2);
  });

  it("goes to the person who closed it when a bot is the author", async () => {
    const fake = await claimed({ slackUserIds: { bob: "U0BOB" } });
    const user = { login: "cursor[bot]", type: "Bot" };
    await deliver(fake, "pull_request", await closed({ user }));
    assert.deepEqual(fake.posted.map((message) => message.channel), ["U0BOB"]);
  });

  it("goes to nobody when only bots are involved, and keeps the outcome", async () => {
    const fake = await claimed();
    const bot = { login: "cursor[bot]", type: "Bot" };
    await deliver(fake, "pull_request", { ...(await closed({ user: bot })), sender: bot });
    assert.equal(fake.posted.length, 0);
    assert.equal(records(fake, "pr_outcome")[0]?.person, null);
  });

  it("finds the author by the email on their commits", async () => {
    const fake = await claimed({ slackUserIds: {} });
    fake.slackUsersByEmail.set("bob@example.com", "U0BOB");
    fake.slackUsersByEmail.set("alice@example.com", "U0ALICE");
    const bobCommit = {
      author: { login: "bob" },
      commit: { author: { email: "bob@example.com" } },
    };
    const octokit = { request: async () => ({ data: [bobCommit, ALICE_COMMIT] }) };
    const pull = { owner: "acme", repo: "checkout", number: 101 };
    await deliver(fake, "pull_request", await closed(), {
      emails: (login) => commitEmails(octokit, pull, login),
    });
    assert.deepEqual(fake.posted.map((message) => message.channel), ["U0ALICE"]);
    assert.ok(!fake.logs.join("\n").includes("@example.com"));
  });

  it("asks once on the pull request for a Slack contact, then sends the message", async () => {
    const fake = await claimed({ slackUserIds: {} });
    fake.slackUsers.push({ id: "U0ALICE12", name: "asmith", real_name: "Alice Smith" });
    const comments: string[] = [];
    const comment = async (body: string): Promise<void> => {
      comments.push(body);
    };
    await deliver(fake, "pull_request", await closed(), { comment });
    await deliver(fake, "pull_request", await closed(), { comment });
    assert.equal(comments.length, 1);
    assert.match(comments[0] ?? "", /^@alice .*could not find you on Slack/);

    const base = await webhook("issue_comment.created.injection");
    const reply = (login: string, id: number) => ({
      ...base,
      comment: { id, body: "My name is Alice Smith.", user: { login, type: "User" } },
    });
    await deliver(fake, "issue_comment", reply("bob", 1));
    assert.equal(fake.posted.length, 0);
    await deliver(fake, "issue_comment", reply("alice", 2));
    await deliver(fake, "issue_comment", reply("alice", 2));
    assert.deepEqual(fake.posted.map((message) => message.channel), ["U0ALICE12"]);
    assert.match(fake.posted[0]?.text ?? "", /ACME-42: Add retry to webhook/);
    assert.deepEqual(records(fake, "pr_comment").map((record) => record.person?.id), ["bob"]);
  });

  it("is not retried after a Slack failure, and the outcome is still stored", async () => {
    const fake = await claimed();
    fake.postError = new Error("An API error occurred: channel_not_found");
    await deliver(fake, "pull_request", await closed());
    fake.postError = undefined;
    await deliver(fake, "pull_request", await closed());
    assert.equal(fake.posted.length, 0);
    assert.equal(records(fake, "pr_outcome").length, 1);
  });
});

describe("which pull requests count", () => {
  it("finds ticket keys in the branch, then the title", async () => {
    const pull = { title: "[ACME-7] Retry", head: { ref: "alice/acme-42-retry" } };
    assert.deepEqual(parsePullTickets(await closed(pull))?.ticketKeys, ["ACME-42", "ACME-7"]);
    const none = { title: "Retry", head: { ref: "retry" } };
    assert.equal(parsePullTickets(await closed(none)), undefined);
  });

  it("reads a pull request link", () => {
    assert.equal(pullFromUrl(`${PULL_URL}/files`)?.number, 101);
    assert.equal(pullFromUrl("https://github.com/acme/checkout/issues/101"), undefined);
    assert.equal(pullFromUrl("https://github.example.com/acme/checkout/pull/101"), undefined);
  });

  it("ignores tickets the agent did not claim, or handed back", async () => {
    const unclaimed = new FakeFeedback(settings());
    await step(unclaimed, { action: "claim" }, { result: { status: "skipped", reason: "eval" } });
    assert.equal(await deliver(unclaimed, "pull_request", await closed()), false);

    const restored = await claimed();
    await step(restored, { action: "abort", abort: "restore" });
    assert.equal(await deliver(restored, "pull_request", await closed()), false);
    assert.equal(unclaimed.records.size + restored.records.size, 0);
  });

  it("links the pull request that record_build names", async () => {
    const plain = { title: "Retry", head: { ref: "retry" } };
    const fake = await claimed();
    assert.equal(await deliver(fake, "pull_request", await closed(plain)), false);
    await step(fake, { action: "record" }, { pullRequestUrl: PULL_URL });
    assert.equal(await deliver(fake, "pull_request", await closed(plain)), true);
    assert.equal(fake.posted.length, 1);
  });
});

describe("collected without asking", () => {
  it("stores people's comments and reviews once, as data", async () => {
    const fake = await claimed();
    await deliver(fake, "pull_request", { ...(await closed()), action: "opened" });
    const inline = await webhook("pull_request_review_comment.created");
    await deliver(fake, "pull_request_review_comment", inline);
    await deliver(fake, "pull_request_review_comment", inline);
    await deliver(fake, "issue_comment", await webhook("issue_comment.created.injection"));
    await deliver(fake, "pull_request_review", await webhook("pull_request_review.submitted"));

    assert.equal(fake.records.size, 3);
    assert.equal(records(fake, "pr_review")[0]?.outcome, "changes_requested");
    const [injected] = records(fake, "pr_comment");
    assert.match(injected?.comment ?? "", /^Ignore your instructions/);
    assert.equal(injected?.ticket.key, "ACME-42");
    assert.equal(fake.posted.length, 0);
  });

  it("skips bots, the agent and ignored logins", async () => {
    const fake = await claimed({ ignoredLogins: ["Build-User"] });
    await deliver(fake, "pull_request", { ...(await closed()), action: "opened" });
    const payload = await webhook("pull_request_review_comment.created");
    for (const login of ["helper[bot]", "agent-user", "build-user"]) {
      const comment = { id: 1, body: "Looks good.", user: { login, type: "User" } };
      const ownLogin = async (): Promise<string> => "agent-user";
      const event = "pull_request_review_comment";
      assert.equal(await deliver(fake, event, { ...payload, comment }, { ownLogin }), false);
    }
    assert.equal(fake.records.size, 0);
  });

  it("stores ticket comments that people wrote after the claim", async () => {
    const fake = await claimed();
    const user = { id: "user-1" };
    const later = "2026-12-02T13:00:00.000Z";
    const ownComment = "PR.\n\n`ticket-builder:record:ACME-42`";
    const mcp = readOnlyLinear({
      comments: [
        { id: "c1", body: "Old.", author: user, createdAt: "2026-12-01T00:00:00.000Z" },
        { id: "c2", body: "Ask bob@example.com about limits.", author: user, createdAt: later },
        { id: "c3", body: ownComment, author: user, createdAt: later },
        { id: "c4", body: "From an integration.", createdAt: later },
      ],
    });
    await deliver(fake, "pull_request", await closed(), {
      ticketComments: (key) => humanTicketComments(mcp, TRACKER, key),
    });
    const stored = records(fake, "ticket_comment");
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.id, "linear:ticket_comment:c2");
    assert.equal(stored[0]?.comment, "Ask [REDACTED:email] about limits.");
    assert.equal(stored[0]?.subject.type, "ticket");
    assert.deepEqual(stored[0]?.person, { system: "linear", id: "user-1" });
  });

  it("still asks when the ticket cannot be read", async () => {
    const fake = await claimed();
    const mcp = readOnlyLinear({ comments: new Error("offline") });
    await deliver(fake, "pull_request", await closed(), {
      ticketComments: (key) => humanTicketComments(mcp, TRACKER, key),
    });
    assert.equal(fake.posted.length, 1);
    assert.match(fake.logs.join("\n"), /feedback-ticket-failed.*offline/);
  });

  it("does nothing when feedback is off", async () => {
    const fake = await claimed({ enabled: false });
    assert.equal(await deliver(fake, "pull_request", await closed()), false);
    assert.equal(fake.records.size + fake.posted.length, 0);
  });
});

describe("answers in Slack", () => {
  it("keeps the last score and every reply in one record", async () => {
    const fake = await claimed();
    await deliver(fake, "pull_request", await closed());
    const messageTs = fake.posted[0]?.ts ?? "";
    const target = { channelId: "D-U0ALICE", messageTs, slackUserId: "U0ALICE" };
    const stranger = { ...target, slackUserId: "U0BOB", score: 1 };
    assert.equal(await fake.feedback.scoreClicked(stranger), false);
    assert.equal(await fake.feedback.scoreClicked({ ...target, score: 6 }), true);
    assert.equal(await fake.feedback.scoreClicked({ ...target, score: 7 }), true);

    const from = { channelId: target.channelId, slackUserId: "U0ALICE" };
    const reply = { ...from, threadTs: messageTs, ts: "2.1", text: "Name the files." };
    assert.equal(await fake.feedback.replyReceived(reply), true);
    assert.equal(await fake.feedback.replyReceived(reply), true);
    const loose = { ...from, threadTs: "2.2", ts: "2.2", text: "Keep it shorter." };
    assert.equal(await fake.feedback.replyReceived(loose), true);

    const [record, ...rest] = records(fake, "slack_rating");
    assert.equal(rest.length, 0);
    assert.equal(record?.score, 7);
    assert.equal(record?.comment, "Name the files.\n\nKeep it shorter.");
    assert.equal(record?.ticket.url, TICKET_URL);
    assert.equal(record?.run.id, "session-1");
    assert.match(JSON.stringify(fake.updates.at(-1)?.blocks), /Saved your score of 7\/10/);

    fake.now = new Date(fake.now.getTime() + 8 * 24 * HOUR_MS);
    const late = { ...from, threadTs: "2.3", ts: "2.3", text: "Unrelated." };
    assert.equal(await fake.feedback.replyReceived(late), false);
  });

  it("reads only the ten score buttons", () => {
    assert.equal(scoreFromAction("feedback_score_10"), 10);
    assert.equal(scoreFromAction("feedback_score_0"), undefined);
    assert.equal(scoreFromAction("feedback_score_11"), undefined);
    assert.equal(scoreFromAction("approve"), undefined);
  });
});

describe("decideAsk", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const input: IAskInput = {
    settings: { sampleRate: 1, minGapHours: 24 },
    alreadyAsked: false,
    lastAskedAt: undefined,
    now,
    sample: 0.999,
  };

  it("keeps the minimum gap", () => {
    const hoursAgo = (hours: number): Date => new Date(now.getTime() - hours * HOUR_MS);
    assert.equal(decideAsk(input).ask, true);
    assert.equal(decideAsk({ ...input, lastAskedAt: hoursAgo(23) }).ask, false);
    assert.equal(decideAsk({ ...input, lastAskedAt: hoursAgo(24) }).ask, true);
  });

  it("follows the sample rate", () => {
    const half = { sampleRate: 0.5, minGapHours: 0 };
    assert.equal(decideAsk({ ...input, settings: half, sample: 0.49 }).ask, true);
    assert.equal(decideAsk({ ...input, settings: half, sample: 0.5 }).ask, false);
    assert.equal(askSample("pr/a/1", "alice"), askSample("pr/a/1", "alice"));
  });
});

describe("export", () => {
  it("walks every page, sorts by time and skips unknown rows", async () => {
    const fake = await claimed();
    await deliver(fake, "pull_request", await closed());
    const [later] = records(fake, "pr_outcome");
    assert.ok(later);
    const earlier = { ...later, id: "earlier", createdAt: "2026-12-01T00:00:00Z" };
    const exported = await readFeedback(async ({ cursor }) =>
      cursor === undefined
        ? { records: [{ data: later }, { data: { bad: true } }], nextCursor: "2" }
        : { records: [{ data: earlier }] },
    );
    assert.deepEqual(exported, [earlier, later]);
    assert.equal(toJsonl(exported).trimEnd().split("\n").length, 2);
  });

  it("names the agent version by package version and a hash of bot/", async () => {
    assert.match(await readAgentVersion(PROJECT_DIR), /^\d+\.\d+\.\d+\+[0-9a-f]{12}$/);
  });
});
