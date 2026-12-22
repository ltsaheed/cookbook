import type { HostKvApi } from "@grok/agent-sdk";
import { FEEDBACK } from "../bot/lib/config.js";
import {
  createFeedback,
  type IFeedback,
  type IFeedbackSettings,
} from "../bot/lib/feedback/collect.js";
import type { FeedbackRecord } from "../bot/lib/feedback/record.js";
import type { ISlackClient, ISlackUser } from "../bot/lib/feedback/slack.js";
import type { IPullsApi } from "../bot/lib/github-pulls.js";
import { cleanUntrusted } from "../bot/lib/redact.js";

type PostedMessage = Parameters<ISlackClient["chat"]["postMessage"]>[0] & { ts: string };

export const NOW = new Date("2026-12-02T12:00:00Z");

/** In-memory Slack, GitHub and storage. Nothing leaves the process. */
export class FakeFeedback {
  now = NOW;
  readonly posted: PostedMessage[] = [];
  readonly comments: string[] = [];
  readonly records = new Map<string, FeedbackRecord>();
  readonly slackUsers: ISlackUser[] = [];
  readonly slackUsersByEmail = new Map<string, string>([["alice@example.com", "U0ALICE12"]]);
  readonly logs: string[] = [];
  readonly kv = memoryKv();
  readonly settings: IFeedbackSettings;
  readonly feedback: IFeedback;
  readonly pulls: IPullsApi = {
    ownLogin: async () => "fix-agent",
    commits: async () => [],
    emails: async (_pullNumber, login) => (login === "alice" ? ["alice@example.com"] : []),
    mergedPull: async () => ({ number: 42, author: { login: "alice", type: "User" } }),
    comment: async (_pullNumber, body) => {
      this.comments.push(body);
    },
  };

  constructor(settings: Partial<IFeedbackSettings> = {}) {
    this.settings = { ...FEEDBACK, ...settings };
    this.feedback = createFeedback({
      agentName: "sonar-fix",
      agentVersion: async () => "0.0.0-test",
      settings: this.settings,
      kv: this.kv,
      slack: async () => this.slackClient(),
      save: async (record) => {
        this.records.set(record.id, record);
      },
      clean: cleanUntrusted,
      now: () => this.now,
      log: (event, fields) => this.log(event, fields),
    });
  }

  log(event: string, fields?: object): void {
    this.logs.push(`${event} ${JSON.stringify(fields ?? {})}`);
  }

  private slackClient(): ISlackClient {
    return {
      chat: {
        postMessage: async (input) => {
          const ts = `1700000000.${String(this.posted.length + 1).padStart(6, "0")}`;
          this.posted.push({ ...input, ts });
          return { channel: `D-${input.channel}`, ts };
        },
        update: async () => undefined,
      },
      users: {
        lookupByEmail: async ({ email }) => {
          const id = this.slackUsersByEmail.get(email);
          if (id === undefined) {
            throw new Error("An API error occurred: users_not_found");
          }
          return { user: { id } };
        },
        info: async ({ user: id }) => ({ user: this.slackUsers.find((user) => user.id === id) }),
        list: async () => ({ members: this.slackUsers }),
      },
      filesUploadV2: async () => undefined,
    };
  }
}

export function memoryKv(): HostKvApi {
  const values = new Map<string, string>();
  return {
    async get(key) {
      const value = values.get(key);
      return value === undefined ? undefined : JSON.parse(value);
    },
    async put(key, value) {
      values.set(key, JSON.stringify(value));
    },
    async delete(key) {
      values.delete(key);
    },
  };
}
