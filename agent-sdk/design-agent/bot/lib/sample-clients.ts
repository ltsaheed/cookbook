import { brandReadSchema } from "./baseline-schema.js";
import { DRAW_DESCRIPTION } from "./draw-script.js";
import type { FigmaPayload, IFigmaClient } from "./figma-client.js";
import type { ILinearClient, LabelEdit } from "./linear-client.js";
import { READ_DESCRIPTION } from "./read-script.js";
import brandPage from "./sample/brand-page.json" with { type: "json" };
import tickets from "./sample/tickets.json" with { type: "json" };

export type LinearWrite =
  | { kind: "comment"; issueKey: string; body: string }
  | { kind: "labels"; issueKey: string; edit: LabelEdit };

/** Answers with the recorded sample brand page. It records drawings and draws nothing. */
export class FakeFigma implements IFigmaClient {
  readonly simulated = true;
  readonly payloads: FigmaPayload[] = [];

  constructor(private readonly brandRead: unknown = brandPage) {}

  async run(payload: FigmaPayload) {
    this.payloads.push(payload);
    switch (payload.description) {
      case READ_DESCRIPTION:
        return { ok: true as const, value: brandReadSchema.parse(this.brandRead) };
      case DRAW_DESCRIPTION: {
        const name = /"screen":"([^"]+)"/.exec(payload.code)?.[1] ?? "Screen";
        const value = {
          nodeId: "100:1",
          name: `${name} v1`,
          version: 1,
          created: true,
          unlinked: [],
          clipped: [],
        };
        return { ok: true as const, value };
      }
      default:
        return { ok: false as const, message: `Unexpected call: ${payload.description}` };
    }
  }
}

export class FakeLinear implements ILinearClient {
  readonly writes: LinearWrite[] = [];

  async readTicket(issueKey: string) {
    const ticket = tickets.find((entry) => entry.id === issueKey);
    if (ticket === undefined) {
      throw new Error(`Linear has no issue ${issueKey}`);
    }
    const { title, description, url, creatorId } = ticket;
    const labels = new Set(ticket.labels);
    for (const write of this.writes) {
      if (write.kind === "labels" && write.issueKey === issueKey) {
        write.edit.add.forEach((label) => labels.add(label));
        write.edit.remove.forEach((label) => labels.delete(label));
      }
    }
    return { issueKey, title, description, labels: [...labels], url, creatorId };
  }

  async readComments(issueKey: string) {
    return this.writes.flatMap((write) =>
      write.kind === "comment" && write.issueKey === issueKey ? [write.body] : [],
    );
  }

  async comment(issueKey: string, body: string) {
    this.writes.push({ kind: "comment", issueKey, body });
  }

  async editLabels(issueKey: string, edit: LabelEdit) {
    this.writes.push({ kind: "labels", issueKey, edit });
  }

  async readUserEmail(userId: string) {
    return `${userId}@example.com`;
  }
}
