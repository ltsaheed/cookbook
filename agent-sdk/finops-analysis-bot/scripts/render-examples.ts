import path from "node:path";

import { isDirectRun, projectRoot } from "../bot/lib/paths.js";
import { printWritten, writeReport } from "./run-report.js";

/**
 * The committed reference reports under examples/. Each date is read from
 * sample-data/ through the same query scripts the agent runs, so these
 * files are exactly what the tools produce for that day. 2026-11-28 has no
 * sample rows on purpose.
 */
export const exampleReports = [
  { slug: "standard-day", date: "2026-11-29" },
  { slug: "high-volume-day", date: "2026-11-27" },
  { slug: "no-activity-day", date: "2026-11-28" },
] as const;

/** Pins the examples to the sample rows, whatever the caller's .env says. */
export const exampleEnv: NodeJS.ProcessEnv = {
  ...process.env,
  FINOPS_ANALYSIS_BOT_DATA_SOURCE: "sample",
  FINOPS_ANALYSIS_BOT_BUSINESS_ID: "cursor",
  FINOPS_ANALYSIS_BOT_DELIVERY: "file",
  FINOPS_ANALYSIS_BOT_TIMEZONE: "UTC",
};

export function exampleDirectory(slug: string): string {
  return path.join(projectRoot(), "examples", slug);
}

async function main(): Promise<void> {
  for (const example of exampleReports) {
    printWritten(await writeReport(example.date, exampleDirectory(example.slug), true, exampleEnv));
  }
}

if (isDirectRun(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "examples failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
