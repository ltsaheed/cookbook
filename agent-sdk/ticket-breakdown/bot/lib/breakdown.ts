import type { HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";

const PREFIX = "breakdown/v1/pending";
const MAX_TICKETS = 40;

const keySchema = z.string().regex(/^[A-Z][A-Z0-9_]+-\d+$/, "Use a Jira key such as ACME-42");

export const breakdownSchema = z.object({
  parent: z.object({
    key: keySchema.describe("Key of the parent ticket"),
    title: z.string().min(1).describe("Summary of the parent ticket"),
  }),
  tickets: z
    .array(
      z.object({
        title: z.string().min(1).describe("Summary, exactly as it appears in your reply"),
        key: keySchema.optional().describe("Only for a child that already exists in Jira"),
      }),
    )
    .min(1)
    .max(MAX_TICKETS)
    .describe("Every child in your reply, in the same order"),
});

export type Breakdown = z.infer<typeof breakdownSchema>;

/** Keep the breakdown until the turn ends, because it is delivered with the final reply. */
export async function recordBreakdown(
  kv: Pick<HostKvApi, "put">,
  sessionId: string,
  breakdown: Breakdown,
): Promise<void> {
  await kv.put(`${PREFIX}/${sessionId}`, breakdown);
}

/** Return and remove the breakdown recorded in this session, if there is one. */
export async function takeBreakdown(
  kv: Pick<HostKvApi, "get" | "delete">,
  sessionId: string,
): Promise<Breakdown | undefined> {
  const key = `${PREFIX}/${sessionId}`;
  const breakdown = breakdownSchema.safeParse(await kv.get(key)).data;
  await kv.delete(key);
  return breakdown;
}
