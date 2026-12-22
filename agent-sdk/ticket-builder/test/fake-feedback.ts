import type { HostKvApi, HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";
import { cleanText } from "../bot/lib/clean-text.js";
import {
  createFeedback,
  type IFeedback,
  type IFeedbackSettings,
} from "../bot/lib/feedback/collect.js";
import type { FeedbackRecord } from "../bot/lib/feedback/record.js";
import type { ISlackClient, ISlackUser } from "../bot/lib/feedback/slack.js";

type PostedMessage = Parameters<ISlackClient["chat"]["postMessage"]>[0] & { ts: string };

/** In-memory Slack and storage. Nothing leaves the process. */
export class FakeFeedback {
  readonly posted: PostedMessage[] = [];
  readonly updates: Parameters<ISlackClient["chat"]["update"]>[0][] = [];
  readonly records = new Map<string, FeedbackRecord>();
  readonly slackUsersByEmail = new Map<string, string>();
  readonly slackUsers: ISlackUser[] = [];
  readonly logs: string[] = [];
  now = new Date("2026-12-02T12:00:00Z");
  postError: Error | undefined;
  readonly feedback: IFeedback;

  constructor(settings: IFeedbackSettings) {
    this.feedback = createFeedback({
      agentName: "ticket-builder",
      agentVersion: async () => "0.0.0-test",
      settings,
      kv: memoryKv(),
      tracker: "linear",
      slack: async () => this.slackClient(),
      save: async (record) => {
        this.records.set(record.id, record);
      },
      clean: cleanText,
      now: () => this.now,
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
        list: async () => ({ members: this.slackUsers }),
      },
      filesUploadV2: async () => undefined,
    };
  }
}

/** Linear read tools that answer from memory. An Error stands for a failed call. */
export function readOnlyLinear(answers: {
  issue?: Record<string, unknown> | Error;
  comments?: Record<string, unknown>[] | Error;
}): HostMcpRegistry {
  const { issue, comments } = answers;
  const answer = (value: unknown): HostMcpCallResult => {
    if (value instanceof Error) {
      throw value;
    }
    return { content: [{ type: "text", text: JSON.stringify(value) }] };
  };
  const registry: Pick<HostMcpRegistry, "names" | "callTool"> = {
    names: () => ["tracker", "writes"],
    callTool: async (_connection, tool) =>
      tool === "get_issue"
        ? answer(issue)
        : answer(comments instanceof Error ? comments : { comments }),
  };
  return registry as unknown as HostMcpRegistry;
}

function memoryKv(): Pick<HostKvApi, "get" | "put" | "delete"> {
  const values = new Map<string, string>();
  const kv = {
    get: async (key: string) => {
      const value = values.get(key);
      return value === undefined ? undefined : JSON.parse(value);
    },
    put: async (key: string, value: unknown) => {
      values.set(key, JSON.stringify(value));
    },
    delete: async (key: string) => values.delete(key),
  };
  return kv as unknown as HostKvApi;
}
