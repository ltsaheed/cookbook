import { FEEDBACK_KIND, type FeedbackRecord, feedbackRecordSchema } from "./record.js";

const PAGE_SIZE = 200;

interface IRecordPage {
  records: readonly { data: unknown }[];
  nextCursor?: string;
}

/** Read every stored record, oldest first. Rows that do not match the format are skipped. */
export async function readFeedback(
  readPage: (input: { kind: string; limit: number; cursor?: string }) => Promise<IRecordPage>,
): Promise<FeedbackRecord[]> {
  const records: FeedbackRecord[] = [];
  let cursor: string | undefined;

  do {
    const page = await readPage({ kind: FEEDBACK_KIND, limit: PAGE_SIZE, cursor });
    for (const row of page.records) {
      const parsed = feedbackRecordSchema.safeParse(row.data);
      if (parsed.success) {
        records.push(parsed.data);
      }
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);

  return records.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}
