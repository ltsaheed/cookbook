import { Resvg } from "@resvg/resvg-js";

import { textWidth } from "../../bot/lib/chart-text.js";
import type { IRenderedReport } from "../../bot/lib/pipeline.js";
import { chartsOf, type IChartView, type IElement, type IReportView } from "./chart-reader.js";

interface IBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface IPixels {
  width: number;
  height: number;
  /** `#RRGGBB` at a point in SVG units. */
  at: (x: number, y: number) => string;
}

const MARGIN = 48;
const SCALE = 1.5;
const SLACK_PX = 1;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_TEXT_CONTRAST = 4.5;
const BACKGROUND = "#FFFFFF";

/** Everything stays inside the margins, and no text touches other text or a filled shape. */
export function checkGeometry(view: IReportView): string[] {
  return chartsOf(view).flatMap((chart) => {
    const placed = chart.elements.map((element) => ({ element, box: boxOf(element) }));
    const outside = placed
      .filter(
        ({ box }) =>
          box.left < MARGIN - SLACK_PX ||
          box.right > chart.width - MARGIN + SLACK_PX ||
          box.top < 0 ||
          box.bottom > chart.height,
      )
      .map(({ element }) => `${chart.id}: ${describe(element)} is outside the margins`);
    const touching = placed.flatMap((left, index) =>
      placed
        .slice(index + 1)
        .filter((right) => left.element.kind === "text" || right.element.kind === "text")
        .filter((right) => overlaps(left.box, right.box))
        .map((right) => `${chart.id}: ${describe(left.element)} touches ${describe(right.element)}`),
    );
    return [...outside, ...touching];
  });
}

/** The PNGs are what people see, so their pixels are compared with what each SVG says. */
export function checkImages(
  first: IRenderedReport,
  second: IRenderedReport,
  view: IReportView,
): string[] {
  const findings: string[] = [];
  if (first.reportSha256 !== second.reportSha256) {
    findings.push("two renders of the same rows have different hashes");
  }
  first.sections.forEach((section, index) => {
    const again = second.sections[index];
    if (!again || !section.png.equals(again.png)) {
      findings.push(`${section.id}: two renders gave different PNG bytes`);
    }
    findings.push(...checkImage(section.png, view.charts[section.id]));
  });
  return findings;
}

function checkImage(png: Buffer, chart: IChartView): string[] {
  if (!png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return [`${chart.id}: the file is not a PNG`];
  }
  const pixels = readPixels(png);
  if (pixels.width !== chart.width * SCALE || pixels.height !== chart.height * SCALE) {
    return [`${chart.id}: the PNG is ${pixels.width} x ${pixels.height}`];
  }
  return chart.elements.flatMap((element) => {
    const box = boxOf(element);
    if (element.kind === "text") {
      const findings = hasInk(pixels, box) ? [] : [`${chart.id}: ${describe(element)} is not visible`];
      if (contrast(element.color, BACKGROUND) < MIN_TEXT_CONTRAST) {
        findings.push(`${chart.id}: ${describe(element)} has too little contrast`);
      }
      return findings;
    }
    // A bar covers its track from the left, so a track is read at its right edge.
    const x = element.role === "track" ? box.right - 1 : (box.left + box.right) / 2;
    const isFullTrack =
      element.role === "track" &&
      chart.elements.some(
        (item) =>
          item.role === "bar" &&
          item.panel === element.panel &&
          item.row === element.row &&
          item.width > element.width - 2,
      );
    const color = pixels.at(x, (box.top + box.bottom) / 2);
    return isFullTrack || color === element.color
      ? []
      : [`${chart.id}: ${describe(element)} is drawn in ${color}, not ${element.color}`];
  });
}

/** resvg also decodes: the PNG is drawn into an SVG of its own size and read back. */
function readPixels(png: Buffer): IPixels {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const image = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
      `width="${width}" height="${height}"><image width="${width}" height="${height}" ` +
      `xlink:href="data:image/png;base64,${png.toString("base64")}"/></svg>`,
    { font: { loadSystemFonts: false } },
  );
  const { pixels } = image.render();
  return {
    width,
    height,
    at: (x, y) => {
      const start = (Math.floor(y * SCALE) * width + Math.floor(x * SCALE)) * 4;
      return `#${pixels.subarray(start, start + 3).toString("hex").toUpperCase()}`;
    },
  };
}

function hasInk(pixels: IPixels, box: IBox): boolean {
  for (let y = box.top; y < box.bottom; y += 1 / SCALE) {
    for (let x = box.left; x < box.right; x += 1 / SCALE) {
      if (contrast(pixels.at(x, y), BACKGROUND) >= MIN_TEXT_CONTRAST - 1) {
        return true;
      }
    }
  }
  return false;
}

/** The area an element fills. Text is measured from its baseline to cap height and descender. */
function boxOf(element: IElement): IBox {
  if (element.kind === "rect") {
    return {
      left: element.x,
      right: element.x + element.width,
      top: element.y,
      bottom: element.y + element.height,
    };
  }
  const width = textWidth(element.value, {
    sizePx: element.sizePx,
    weight: element.weight === 700 ? 700 : 400,
  });
  const offsets: Record<string, number> = { start: 0, middle: width / 2, end: width };
  const left = element.x - (offsets[element.anchor] ?? 0);
  return {
    left,
    right: left + width,
    top: element.y - element.sizePx * 0.76,
    bottom: element.y + element.sizePx * 0.22,
  };
}

function overlaps(left: IBox, right: IBox): boolean {
  return (
    left.left < right.right &&
    right.left < left.right &&
    left.top < right.bottom &&
    right.top < left.bottom
  );
}

function describe(element: IElement): string {
  const row = element.row >= 0 ? ` ${element.row + 1}` : "";
  return element.kind === "text" ? `"${element.value}"` : `${element.role}${row}`;
}

function contrast(left: string, right: string): number {
  const [light = 0, dark = 0] = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

function luminance(color: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
