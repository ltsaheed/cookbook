import type { HostFilesApi, HostKvApi } from "@grok/agent-sdk";
import { z } from "zod";

import { loadConfig } from "./config.js";
import type { IDailyReport } from "./metrics.js";
import { buildDailyArtifacts, type IReportArtifacts } from "./pipeline.js";
import { postSlackMessage, uploadSlackThreadImage, type ISlackClient } from "./slack.js";
import { THEME } from "./theme.js";

export interface IDeliveryInput {
  reportDate: string;
  env: NodeJS.ProcessEnv;
  files: Pick<HostFilesApi, "write">;
  kv: Pick<HostKvApi, "get" | "put">;
  fetchFn?: typeof fetch;
  /** Called once a run has posted the last missing part of a thread. It must not throw. */
  onDelivered?: (posted: IPostedReport) => Promise<unknown>;
}

export interface IPostedReport {
  report: IDailyReport;
  channelId: string;
  threadTs: string;
}

export type DeliveryResult = {
  delivered: "slack" | "file" | "deduped";
  reportDate: string;
  businessId: string;
  highlights: string;
  reportSha256: string;
  /** The parent message's `ts`. Null when nothing was posted to Slack. */
  threadTs: string | null;
  chartCount: number;
};

interface IThreadInput {
  key: string;
  channel: string;
  client: ISlackClient;
  artifacts: IReportArtifacts;
}

const FILE_SCOPE = { scope: { kind: "deployment", partition: "finops" } } as const;

/** Saved after every Slack write, so a run that fails midway can continue its thread. */
const storedThreadSchema = z.object({
  reportSha256: z.string(),
  highlights: z.string(),
  channel: z.string(),
  threadTs: z.string(),
  postedSections: z.array(z.string()),
});
type StoredThread = z.infer<typeof storedThreadSchema>;

/** Stores the Slack text and each chart in agent files. */
export async function storeArtifacts(
  files: Pick<HostFilesApi, "write">,
  artifacts: IReportArtifacts,
): Promise<void> {
  const { businessId, reportDate } = artifacts.report;
  const stem = `${businessId}/${reportDate}`;
  await files.write(`${stem}.highlights.txt`, artifacts.highlights, FILE_SCOPE);
  for (const section of artifacts.sections) {
    await files.write(`${stem}/${section.fileName}`, section.png, FILE_SCOPE);
  }
}

/** Builds and stores the report, then posts its thread unless the same report is already posted. */
export async function deliverDailyReport(input: IDeliveryInput): Promise<DeliveryResult> {
  const config = loadConfig(input.env);
  const artifacts = await buildDailyArtifacts(input.reportDate, input.env);
  await storeArtifacts(input.files, artifacts);
  const result: DeliveryResult = {
    delivered: "file",
    reportDate: input.reportDate,
    businessId: config.businessId,
    highlights: artifacts.highlights,
    reportSha256: artifacts.reportSha256,
    threadTs: null,
    chartCount: artifacts.sections.length,
  };
  if (config.delivery === "file") {
    return result;
  }
  if (!config.slackBotToken || !config.slackChannel) {
    throw new Error("Slack delivery is missing a token or channel.");
  }

  const key = `finops:${config.businessId}:${input.reportDate}`;
  const stored = storedThreadSchema.safeParse(await input.kv.get(key));
  const previous =
    stored.success && stored.data.reportSha256 === artifacts.reportSha256 ? stored.data : undefined;
  if (previous && isComplete(previous, artifacts)) {
    return { ...result, delivered: "deduped", threadTs: previous.threadTs };
  }
  const thread: IThreadInput = {
    key,
    channel: config.slackChannel,
    client: { token: config.slackBotToken, fetchFn: input.fetchFn },
    artifacts,
  };
  const started =
    previous?.channel === config.slackChannel ? previous : await startThread(input.kv, thread);
  await postCharts(input.kv, thread, started);
  await input.onDelivered?.({
    report: artifacts.report,
    channelId: config.slackChannel,
    threadTs: started.threadTs,
  });
  return { ...result, delivered: "slack", threadTs: started.threadTs };
}

function isComplete(stored: StoredThread, artifacts: IReportArtifacts): boolean {
  return artifacts.sections.every((section) => stored.postedSections.includes(section.id));
}

async function startThread(kv: IDeliveryInput["kv"], thread: IThreadInput): Promise<StoredThread> {
  const { highlights, reportSha256 } = thread.artifacts;
  const threadTs = await postSlackMessage(thread.client, {
    channel: thread.channel,
    text: highlights,
  });
  const started: StoredThread = {
    reportSha256,
    highlights,
    channel: thread.channel,
    threadTs,
    postedSections: [],
  };
  await kv.put(thread.key, started);
  return started;
}

/** One at a time, so the replies keep the section order. */
async function postCharts(
  kv: IDeliveryInput["kv"],
  thread: IThreadInput,
  started: StoredThread,
): Promise<void> {
  const { reportDate } = thread.artifacts.report;
  const postedSections = [...started.postedSections];
  for (const section of thread.artifacts.sections) {
    if (postedSections.includes(section.id)) {
      continue;
    }
    await uploadSlackThreadImage(thread.client, {
      channel: thread.channel,
      threadTs: started.threadTs,
      fileName: `${THEME.fileStem}-${reportDate}-${section.fileName}`,
      title: `${THEME.title}: ${section.title}, ${reportDate}`,
      altText: section.altText,
      comment: section.summary,
      png: section.png,
    });
    postedSections.push(section.id);
    await kv.put(thread.key, { ...started, postedSections: [...postedSections] });
  }
}
