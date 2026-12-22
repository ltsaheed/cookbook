import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readDateArg } from "../bot/lib/dates.js";
import { isDirectRun } from "../bot/lib/paths.js";
import { buildDailyArtifacts } from "../bot/lib/pipeline.js";

type Flags = {
  date: string;
  out: string;
  png: boolean;
};

export type WrittenReport = {
  pdfPath: string;
  highlightsPath: string;
  pagePaths: string[];
};

const PAGE_PNG = /^page-\d+\.png$/;
const PNG_DPI = "110";

function readFlags(argv: readonly string[]): Flags {
  const date = readDateArg(argv);
  const outIndex = argv.indexOf("--out");
  const out = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (!out) {
    throw new Error("Pass --out <directory>");
  }
  return { date, out, png: argv.includes("--png") };
}

/**
 * Builds the report twice and refuses to write when the two runs differ.
 * Writes report.pdf and highlights.txt, plus page-N.png for every page
 * when `png` is set (needs pdftoppm from Poppler).
 */
export async function writeReport(
  date: string,
  directory: string,
  png: boolean,
  env: NodeJS.ProcessEnv = process.env,
): Promise<WrittenReport> {
  const first = await buildDailyArtifacts(date, env);
  const second = await buildDailyArtifacts(date, env);
  if (!first.pdf.equals(second.pdf) || first.highlights !== second.highlights) {
    throw new Error("Two report runs produced different output.");
  }
  fs.mkdirSync(directory, { recursive: true });
  const pdfPath = path.join(directory, "report.pdf");
  const highlightsPath = path.join(directory, "highlights.txt");
  fs.writeFileSync(pdfPath, first.pdf);
  fs.writeFileSync(highlightsPath, `${first.highlights}\n`);
  const pagePaths: string[] = [];
  if (png) {
    for (const name of fs.readdirSync(directory)) {
      if (PAGE_PNG.test(name)) {
        fs.rmSync(path.join(directory, name));
      }
    }
    for (let page = 1; page <= first.pageCount; page += 1) {
      const image = renderPage(pdfPath, page);
      if (!image.equals(renderPage(pdfPath, page))) {
        throw new Error(`Two PNG renders of page ${page} differed.`);
      }
      const pagePath = path.join(directory, `page-${page}.png`);
      fs.writeFileSync(pagePath, image);
      pagePaths.push(pagePath);
    }
  }
  return { pdfPath, highlightsPath, pagePaths };
}

function renderPage(pdfPath: string, page: number): Buffer {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "finops-png-"));
  const stem = path.join(directory, "page");
  try {
    execFileSync(
      "pdftoppm",
      ["-png", "-f", String(page), "-l", String(page), "-r", PNG_DPI, "-singlefile", pdfPath, stem],
      { stdio: "pipe" },
    );
    return stripAncillary(fs.readFileSync(`${stem}.png`));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Drop timestamp and text chunks so a second render of the same PDF matches. */
function stripAncillary(png: Buffer): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!png.subarray(0, 8).equals(signature)) {
    throw new Error("pdftoppm did not write a PNG.");
  }
  const drop = new Set(["tIME", "tEXt", "zTXt", "iTXt", "eXIf"]);
  const parts: Buffer[] = [signature];
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > png.length) {
      throw new Error("PNG chunk overruns the file.");
    }
    if (!drop.has(type)) {
      parts.push(png.subarray(offset, chunkEnd));
    }
    offset = chunkEnd;
    if (type === "IEND") {
      break;
    }
  }
  return Buffer.concat(parts);
}

export function printWritten(written: WrittenReport): void {
  for (const filePath of [written.pdfPath, written.highlightsPath, ...written.pagePaths]) {
    process.stdout.write(`${filePath}\n`);
  }
}

async function main(): Promise<void> {
  const flags = readFlags(process.argv);
  printWritten(await writeReport(flags.date, flags.out, flags.png));
}

if (isDirectRun(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "report failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
