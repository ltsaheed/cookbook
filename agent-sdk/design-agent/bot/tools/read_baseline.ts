import { defineTool } from "@grok/agent-sdk/tools";
import { z } from "zod";
import { readBaseline } from "../lib/baseline-store.js";
import { brandModes, propertyName } from "../lib/check-screen.js";
import { fenceUntrusted } from "../lib/untrusted.js";

export default defineTool({
  description:
    "List the names build_ui accepts: color and number tokens with their values and allowed uses, text styles, components with their properties, and modes.",
  inputSchema: z.object({
    repo: z.string().describe("Configured repository, such as acme/storefront."),
  }),
  effect: "read",
  async execute({ repo }, ctx) {
    const baseline = await readBaseline(ctx.host.files, repo);
    if (baseline === undefined) {
      return { status: "no_baseline", message: "Call sync_baseline for this repository first." };
    }

    const names = {
      modes: brandModes(baseline.tokens),
      tokens: baseline.tokens.map(({ name, kind, values, scopes }) => ({
        name,
        kind,
        values,
        scopes,
      })),
      textStyles: baseline.textStyles.map(({ name, fontFamily, fontStyle, fontSize }) => ({
        name,
        font: `${fontFamily} ${fontStyle} ${fontSize}`,
      })),
      components: baseline.components.map(({ name, description, properties }) => ({
        name,
        description,
        properties: properties.map(({ key, type, defaultValue, options }) => ({
          name: propertyName(key),
          type,
          defaultValue,
          options,
        })),
      })),
    };
    return {
      status: "ready",
      hash: baseline.manifest.hash,
      baseline: fenceUntrusted("brand page", JSON.stringify(names)),
    };
  },
});
