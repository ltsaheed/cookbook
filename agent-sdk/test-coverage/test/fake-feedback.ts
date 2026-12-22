import {
  createFeedback,
  type IFeedback,
  type IFeedbackDeps,
} from "../bot/lib/feedback/collect.js";
import type { FeedbackRecord } from "../bot/lib/feedback/record.js";
import type { ISlackClient, ISlackUser } from "../bot/lib/feedback/slack.js";
import { cleanUntrusted } from "../bot/lib/redact.js";

type PostedMessage = Parameters<ISlackClient["chat"]["postMessage"]>[0] & { ts: string };

/** In-memory Slack and storage for tests. Nothing leaves the process. */
export class FakeFeedback {
  readonly posted: PostedMessage[] = [];
  readonly updates: Parameters<ISlackClient["chat"]["update"]>[0][] = [];
  readonly records = new Map<string, FeedbackRecord>();
  readonly slackUsersByEmail = new Map<string, string>();
  readonly slackUsers: ISlackUser[] = [];
  readonly logs: string[] = [];
  postError: Error | undefined;
  readonly feedback: IFeedback;

  constructor(options: Pick<IFeedbackDeps, "settings" | "now">) {
    this.feedback = createFeedback({
      agentName: "test-coverage",
      agentVersion: async () => "0.0.0-test",
      settings: options.settings,
      kv: memoryKv(),
      slack: async () => this.slackClient(),
      save: async (record) => {
        this.records.set(record.id, record);
      },
      clean: cleanUntrusted,
      now: options.now,
      log: (event, fields) => this.logs.push(`${event} ${JSON.stringify(fields ?? {})}`),
    });
  }

  private slackClient(): ISlackClient {
    return {
      chat: {
        postMessage: async (input) => {
          if (this.postError !== undefined) {
            throw this.postError;
          }
          const ts = `1700000000.${String(this.posted.length + 1).padStart(6, "0")}`;
          this.posted.push({ ...input, ts });
          return { channel: `D-${input.channel}`, ts };
        },
        update: async (input) => {
          this.updates.push(input);
        },
      },
      users: {
        lookupByEmail: async ({ email }) => {
          const id = this.slackUsersByEmail.get(email);
          if (id === undefined) {
            throw new Error("An API error occurred: users_not_found");
          }
          return { user: { id } };
        },
        info: async ({ user: id }) => {
          const user = this.slackUsers.find((candidate) => candidate.id === id);
          if (user === undefined) {
            throw new Error("An API error occurred: user_not_found");
          }
          return { user };
        },
        list: async ({ cursor }) => {
          const index = Number(cursor ?? 0);
          const next = index + 1 < this.slackUsers.length ? String(index + 1) : "";
          return {
            members: this.slackUsers.slice(index, index + 1),
            response_metadata: { next_cursor: next },
          };
        },
      },
      filesUploadV2: async () => undefined,
    };
  }
}

function memoryKv(): IFeedbackDeps["kv"] {
  const values = new Map<string, string>();
  return {
    async get(key) {
      const value = values.get(key);
      return value === undefined ? undefined : JSON.parse(value);
    },
    async put(key, value) {
      values.set(key, JSON.stringify(value));
    },
  };
}
