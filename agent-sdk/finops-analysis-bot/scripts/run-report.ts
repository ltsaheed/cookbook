import fs from "node:fs";
import path from "node:path";

import { readDateArg } from "../bot/lib/dates.js";
import { sha256 } from "../bot/lib/hash.js";
import { isDirectRun } from "../bot/lib/paths.js";
import { buildDailyArtifacts, type IReportArtifacts } from "../bot/lib/pipeline.js";

interface IFlags {
  date: string;
  out: string;
}

const CHART_PNG = /^\d{2}-[a-z-]+\.png$/;

/**
 * Builds the report twice and refuses to write when the two runs differ.
 * Writes highlights.txt (the parent message), thread.json (each reply), and
 * one PNG per section. Returns the paths.
 */
export async function writeReport(
  date: string,
  directory: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const first = await buildDailyArtifacts(date, env);
  const second = await buildDailyArtifacts(date, env);
  const samePngs = first.sections.every((section, index) => {
    const other = second.sections[index];
    return other !== undefined && section.png.equals(other.png);
  });
  if (first.reportSha256 !== second.reportSha256 || !samePngs) {
    throw new Error("Two report runs produced different output.");
  }
  fs.mkdirSync(directory, { recursive: true });
  for (const name of fs.readdirSync(directory)) {
    if (CHART_PNG.test(name)) {
      fs.rmSync(path.join(directory, name));
    }
  }
  const files: [string, string | Buffer][] = [
    ["highlights.txt", `${first.highlights}\n`],
    ["thread.json", threadJson(first)],
    ...first.sections.map((section): [string, Buffer] => [section.fileName, section.png]),
  ];
  return files.map(([name, contents]) => {
    const filePath = path.join(directory, name);
    fs.writeFileSync(filePath, contents);
    return filePath;
  });
}

/** Each reply, with the hash of the chart's SVG, which is the same on every machine. */
export function threadJson(artifacts: IReportArtifacts): string {
  const replies = artifacts.sections.map((section) => ({
    section: section.id,
    file: section.fileName,
    summary: section.summary,
    altText: section.altText,
    svgSha256: sha256(section.svg),
  }));
  return `${JSON.stringify(replies, null, 2)}\n`;
}

export function printWritten(paths: readonly string[]): void {
  for (const filePath of paths) {
    process.stdout.write(`${filePath}\n`);
  }
}

function readFlags(argv: readonly string[]): IFlags {
  const date = readDateArg(argv);
  const outIndex = argv.indexOf("--out");
  const out = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (!out) {
    throw new Error("Pass --out <directory>");
  }
  return { date, out };
}

async function main(): Promise<void> {
  const flags = readFlags(process.argv);
  printWritten(await writeReport(flags.date, flags.out));
}

if (isDirectRun(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "report failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
