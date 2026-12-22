import { createRequire } from "node:module";

import { Resvg, type ResvgRenderOptions } from "@resvg/resvg-js";

export type FontWeight = 400 | 700;

export interface ITextStyle {
  sizePx: number;
  weight: FontWeight;
}

const UNDRAWABLE = /[^\x20-\x7E\xA0-\xAC\xAE-\u0148\u014A-\u017F\u0391-\u03C9\u0400-\u045F\u2013\u2014\u2018-\u201D\u2026]/gu;
const ELLIPSIS = "…";
const fontPackage = createRequire(import.meta.url);

/**
 * Inter ships with the project. System fonts stay off, because a hosted
 * machine may have none, and resvg then draws no text and reports no error.
 */
export function fontOptions(): NonNullable<ResvgRenderOptions["font"]> {
  return {
    loadSystemFonts: false,
    fontFiles: [
      fontPackage.resolve("@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf"),
      fontPackage.resolve("@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf"),
    ],
    defaultFontFamily: "Inter",
  };
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** One line of characters Inter can draw. Any other character becomes "?". */
export function drawable(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").replace(UNDRAWABLE, "?").trim();
}

export function textWidth(value: string, style: ITextStyle): number {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">` +
    `<text x="0" y="0" font-family="Inter" font-size="${style.sizePx}" ` +
    `font-weight="${style.weight}">${escapeXml(value)}</text></svg>`;
  return new Resvg(svg, { font: fontOptions() }).getBBox()?.width ?? 0;
}

/** Cuts a name that is too wide and ends it with an ellipsis. */
export function fitLabel(value: string, maxWidth: number, style: ITextStyle): string {
  const text = drawable(value);
  if (textWidth(text, style) <= maxWidth) {
    return text;
  }
  const characters = [...text];
  let low = 0;
  let high = characters.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = `${characters.slice(0, middle).join("").trimEnd()}${ELLIPSIS}`;
    if (textWidth(candidate, style) <= maxWidth) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return `${characters.slice(0, low).join("").trimEnd()}${ELLIPSIS}`;
}

/** The size at which a figure fits. A figure is never cut, because a cut amount reads as a smaller one. */
export function fitFigureSize(value: string, maxWidth: number, style: ITextStyle): number {
  const width = textWidth(value, style);
  if (width <= maxWidth) {
    return style.sizePx;
  }
  return Math.floor((style.sizePx * maxWidth * 10) / width) / 10;
}
