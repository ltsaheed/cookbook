import type { HostKvApi } from "@grok/agent-sdk";
import type { IJiraActivity, IJiraReader, IJiraTicket } from "../bot/lib/jira.js";
import { createFeedback, type IFeedback, type IFeedbackDeps } from "../bot/lib/feedback/collect.js";
import type { FeedbackRecord } from "../bot/lib/feedback/record.js";
import type { ISlackClient } from "../bot/lib/feedback/slack.js";
import { cleanUntrusted } from "../bot/lib/redact.js";

type StoredValue = Parameters<HostKvApi["put"]>[1];
type PostedMessage = Parameters<ISlackClient["chat"]["postMessage"]>[0] & { ts: string };

/** In-memory Slack, Jira and storage. Nothing leaves the process. */
export class FakeFeedback {
  readonly posted: PostedMessage[] = [];
  readonly updates: Parameters<ISlackClient["chat"]["update"]>[0][] = [];
  readonly records = new Map<string, FeedbackRecord>();
  readonly slackUsersByEmail = new Map<string, string>();
  readonly logs: string[] = [];
  readonly activityReads: string[] = [];
  activity: IJiraActivity = { children: [], comments: [] };
  jiraError: Error | undefined;
  postError: Error | undefined;
  readonly feedback: IFeedback;

  private readonly values = new Map<string, StoredValue>();

  constructor(options: Pick<IFeedbackDeps, "settings" | "now"> & { ticket: IJiraTicket }) {
    this.feedback = createFeedback({
      agentName: "ticket-breakdown",
      agentVersion: async () => "0.0.0-test",
      settings: options.settings,
      kv: {
        get: async (key) => structuredClone(this.values.get(key)),
        put: async (key, value) => {
          this.values.set(key, structuredClone(value));
        },
      },
      jira: this.jiraReader(options.ticket),
      slack: async () => this.slackClient(),
      save: async (record) => {
        this.records.set(record.id, record);
      },
      clean: cleanUntrusted,
      now: options.now,
      log: (event, fields) => this.logs.push(`${event} ${JSON.stringify(fields ?? {})}`),
    });
  }

  private jiraReader(ticket: IJiraTicket): IJiraReader {
    return {
      readTicket: async () => {
        if (this.jiraError !== undefined) {
          throw this.jiraError;
        }
        return ticket;
      },
      readActivity: async (key) => {
        this.activityReads.push(key);
        if (this.jiraError !== undefined) {
          throw this.jiraError;
        }
        return this.activity;
      },
    };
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
    };
  }
}
