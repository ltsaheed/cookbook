import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { readFeedback } from "../bot/lib/feedback/export.js";
import { toJsonl } from "../bot/lib/feedback/record.js";

/** Write every feedback record from a local agent server to a JSONL file. */

const pageSchema = z.object({
  artifacts: z.array(z.object({ data: z.unknown() })),
  nextPageToken: z.string().nullish(),
});

const { values } = parseArgs({
  // pnpm passes the "--" separator through.
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    url: { type: "string" },
    out: { type: "string", default: "feedback.jsonl" },
  },
});

if (values.url === undefined) {
  console.error("Usage: pnpm feedback:export --url <agent URL> [--out feedback.jsonl]");
  process.exit(1);
}

const endpoint = `${values.url.replace(/\/+$/, "")}/v1/artifacts`;
const records = await readFeedback(async ({ kind, limit, cursor }) => {
  const query = new URLSearchParams({ kind, limit: String(limit) });
  if (cursor !== undefined) {
    query.set("pageToken", cursor);
  }
  const response = await fetch(`${endpoint}?${query}`);
  if (!response.ok) {
    throw new Error(`${endpoint} answered ${response.status}`);
  }

  const page = pageSchema.parse(await response.json());
  return { records: page.artifacts, nextCursor: page.nextPageToken ?? undefined };
});

await writeFile(values.out, toJsonl(records));
console.log(`Wrote ${records.length} feedback records to ${values.out}`);
