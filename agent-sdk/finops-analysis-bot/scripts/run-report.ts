import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readDateArg } from "../bot/lib/dates.js";
import { buildDailyArtifacts } from "../bot/lib/pipeline.js";

type Flags = {
  date: string;
  out: string;
  png: boolean;
  media?: string;
};

function readFlags(argv: readonly string[]): Flags {
  const date = readDateArg(argv);
  const outIndex = argv.indexOf("--out");
  const out = outIndex >= 0 ? argv[outIndex + 1] : "examples";
  if (!out) {
    throw new Error("Pass --out <directory>");
  }
  const mediaIndex = argv.indexOf("--media");
  const media = mediaIndex >= 0 ? argv[mediaIndex + 1] : undefined;
  if (mediaIndex >= 0 && !media) {
    throw new Error("Pass --media <directory>");
  }
  return { date, out, png: argv.includes("--png"), media };
}

function writePdf(directory: string, pdf: Buffer, highlights: string): { pdfPath: string; highlightsPath: string } {
  fs.mkdirSync(directory, { recursive: true });
  const pdfPath = path.join(directory, "finops-sample-report.pdf");
  const highlightsPath = path.join(directory, "finops-highlights.txt");
  fs.writeFileSync(pdfPath, pdf);
  fs.writeFileSync(highlightsPath, `${highlights}\n`);
  return { pdfPath, highlightsPath };
}

function renderPng(pdfPath: string, pngPath: string): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "finops-png-"));
  const stem = path.join(directory, "page");
  execFileSync("pdftoppm", ["-png", "-f", "1", "-l", "1", "-r", "144", "-singlefile", pdfPath, stem], {
    stdio: "pipe",
  });
  const raw = fs.readFileSync(`${stem}.png`);
  fs.writeFileSync(pngPath, stripAncillary(raw));
  fs.rmSync(directory, { recursive: true, force: true });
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

async function main(): Promise<void> {
  const flags = readFlags(process.argv);
  const first = await buildDailyArtifacts(flags.date);
  const second = await buildDailyArtifacts(flags.date);
  if (!first.pdf.equals(second.pdf) || first.highlights !== second.highlights) {
    throw new Error("Two report runs produced different output.");
  }
  const written = writePdf(flags.out, first.pdf, first.highlights);
  process.stdout.write(`${written.pdfPath}\n${written.highlightsPath}\n`);
  if (flags.png || flags.media) {
    const pngPath = path.join(flags.out, "finops-sample-report-page1.png");
    renderPng(written.pdfPath, pngPath);
    const again = path.join(os.tmpdir(), `finops-page-${process.pid}.png`);
    renderPng(written.pdfPath, again);
    const left = fs.readFileSync(pngPath);
    const right = fs.readFileSync(again);
    fs.rmSync(again, { force: true });
    if (!left.equals(right)) {
      throw new Error("Two PNG renders of the first page differed.");
    }
    process.stdout.write(`${pngPath}\n`);
    if (flags.media) {
      fs.mkdirSync(flags.media, { recursive: true });
      const mediaPdf = path.join(flags.media, "finops-sample-report.pdf");
      const mediaPng = path.join(flags.media, "finops-sample-report-page1.png");
      fs.copyFileSync(written.pdfPath, mediaPdf);
      fs.copyFileSync(pngPath, mediaPng);
      process.stdout.write(`${mediaPdf}\n${mediaPng}\n`);
    }
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "report failed";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
