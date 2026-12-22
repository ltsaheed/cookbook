import {
  createFeedback,
  type IFeedback,
  type IFeedbackDeps,
} from "./feedback/collect.js";
import type { FeedbackRecord } from "./feedback/record.js";
import type { ISlackClient } from "./feedback/slack.js";
import { cleanUntrusted } from "./redact.js";
import { memoryKv } from "./state.js";

type PostedMessage = Parameters<ISlackClient["chat"]["postMessage"]>[0] & { ts: string };

/** In-memory Slack and storage for tests and evals. Nothing leaves the process. */
export class FakeFeedback {
  readonly posted: PostedMessage[] = [];
  readonly updates: Parameters<ISlackClient["chat"]["update"]>[0][] = [];
  readonly records = new Map<string, FeedbackRecord>();
  readonly slackUsersByEmail = new Map<string, string>();
  readonly logs: string[] = [];
  postError: Error | undefined;
  readonly feedback: IFeedback;

  constructor(options: Pick<IFeedbackDeps, "settings" | "now">) {
    this.feedback = createFeedback({
      agentName: "ci-remediation",
      agentVersion: async () => "0.0.0-test",
      settings: options.settings,
      kv: memoryKv(),
      slack: async () => this.slackClient(),
      save: async (record) => {
        this.records.set(record.id, record);
      },
      clean: (text) => cleanUntrusted(text, { aggressive: true }).text,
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
      },
      filesUploadV2: async () => undefined,
    };
  }
}
