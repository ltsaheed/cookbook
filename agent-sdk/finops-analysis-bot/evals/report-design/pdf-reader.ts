/**
 * Reads the filled rectangles and the text back out of the PDF bytes.
 *
 * The renderer writes uncompressed content streams, so the operators are
 * plain text. The design checks grade the renderer's marks; this reader lets
 * an eval confirm those marks are what the file really contains.
 */

export type PdfRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
};

export type PdfPage = {
  rects: PdfRect[];
  /** Filled shapes that are not rectangles. The report draws none, so any is a logo or other artwork. */
  outlines: number;
  /** Text runs in draw order. A wrapped paragraph is one run per line. */
  text: string[];
};

const STREAM = /stream\n([\s\S]*?)\nendstream/g;
const RECT = /^(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re$/;
const FILL_COLOR = /^([\d.]+) ([\d.]+) ([\d.]+) scn$/;
const MOVE_TO = /^-?[\d.]+ -?[\d.]+ m$/;
const SHOW_TEXT = /^\[(.*)\] TJ$/;
const HEX_RUN = /<([0-9a-fA-F]*)>/g;

function hex(channel: string): string {
  return Math.round(Number(channel) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

function readPage(stream: string): PdfPage {
  const page: PdfPage = { rects: [], outlines: 0, text: [] };
  let color = "#000000";
  let pending: Omit<PdfRect, "color">[] = [];
  let outline = false;
  for (const line of stream.split("\n")) {
    const rect = RECT.exec(line);
    if (rect) {
      pending.push({
        x: Number(rect[1]),
        y: Number(rect[2]),
        width: Number(rect[3]),
        height: Number(rect[4]),
      });
      continue;
    }
    const fillColor = FILL_COLOR.exec(line);
    if (fillColor) {
      color = `#${hex(fillColor[1] ?? "0")}${hex(fillColor[2] ?? "0")}${hex(fillColor[3] ?? "0")}`;
      continue;
    }
    if (MOVE_TO.test(line)) {
      outline = true;
      continue;
    }
    if (line === "f") {
      page.rects.push(...pending.map((box) => ({ ...box, color })));
      page.outlines += outline ? 1 : 0;
      pending = [];
      outline = false;
      continue;
    }
    const shown = SHOW_TEXT.exec(line);
    if (shown) {
      const runs = [...(shown[1] ?? "").matchAll(HEX_RUN)].map((run) =>
        Buffer.from(run[1] ?? "", "hex").toString("latin1"),
      );
      page.text.push(runs.join(""));
    }
  }
  return page;
}

/** One entry per page, in page order. */
export function readPdf(pdf: Buffer): PdfPage[] {
  const source = pdf.toString("latin1");
  const pages: PdfPage[] = [];
  for (const match of source.matchAll(STREAM)) {
    const stream = match[1] ?? "";
    // Every page stream opens by flipping the y axis to a top-left origin.
    if (stream.startsWith("1 0 0 -1 0 ")) {
      pages.push(readPage(stream));
    }
  }
  return pages;
}
