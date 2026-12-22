import { Resvg } from "@resvg/resvg-js";

import { fontOptions } from "./chart-text.js";
import { THEME } from "./theme.js";

/** Rasterizes a chart in process, with no browser. */
export function renderChartPng(svg: string): Buffer {
  const image = new Resvg(svg, {
    font: fontOptions(),
    fitTo: { mode: "zoom", value: THEME.chart.scale },
  });
  return image.render().asPng();
}
