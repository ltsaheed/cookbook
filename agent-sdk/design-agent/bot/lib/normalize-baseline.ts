import { createHash } from "node:crypto";
import { z } from "zod";
import {
  type Baseline,
  type BrandRead,
  type BrandToken,
  componentsFileSchema,
  fontsFileSchema,
  manifestSchema,
  type RawVariable,
  tokensFileSchema,
} from "./baseline-schema.js";

export type NormalizeInput = {
  repo: string;
  brandPageUrl: string;
  fileKey: string;
  reads: BrandRead[];
};

export type NormalizeResult =
  | { ok: true; baseline: Baseline; skipped: string[] }
  | { ok: false; problems: string[] };

type BrandItem = BrandRead["items"][number];
type Collection = BrandRead["collections"][number];
type TokenRead = { token: BrandToken } | { problem: string } | { skipped: string };

const MAX_ALIAS_DEPTH = 10;
const STYLE_MODE = "Default";

const aliasSchema = z.object({ type: z.literal("VARIABLE_ALIAS"), id: z.string() });
const colorSchema = z.object({
  r: z.number(),
  g: z.number(),
  b: z.number(),
  a: z.number().default(1),
});

export function normalizeBaseline(input: NormalizeInput): NormalizeResult {
  const first = input.reads[0];
  if (first === undefined) {
    return { ok: false, problems: ["Figma returned no brand page"] };
  }

  const items = input.reads.flatMap((read) => read.items);
  const problems: string[] = [];
  const skipped: string[] = [];
  const tokens: BrandToken[] = [];
  for (const read of readTokens(items, first.collections)) {
    if ("token" in read) {
      tokens.push(read.token);
    } else if ("problem" in read) {
      problems.push(read.problem);
    } else {
      skipped.push(read.skipped);
    }
  }

  const textStyles = items.flatMap((item) => {
    if (item.kind !== "textStyle") {
      return [];
    }
    const { kind: _kind, ...style } = item;
    return [style];
  });
  const components = items.flatMap((item) => {
    if (item.kind !== "component") {
      return [];
    }
    const { kind: _kind, ...component } = item;
    return [component];
  });

  problems.push(
    ...duplicates("token", tokens),
    ...duplicates("text style", textStyles),
    ...duplicates("component", components),
  );
  if (!tokens.some((token) => token.kind === "color")) {
    problems.push("The brand file has no color variables or single-color paint styles");
  }
  if (textStyles.length === 0) {
    problems.push("The brand file has no text styles, so there are no brand fonts to use");
  }
  if (problems.length > 0) {
    return { ok: false, problems };
  }

  const files = {
    tokens: tokensFileSchema.parse({ tokens: byName(tokens) }).tokens,
    textStyles: fontsFileSchema.parse({ textStyles: byName(textStyles) }).textStyles,
    components: componentsFileSchema.parse({ components: byName(components) }).components,
  };
  const manifest = manifestSchema.parse({
    schemaVersion: 1,
    repo: input.repo,
    brandPage: { url: input.brandPageUrl, fileKey: input.fileKey, pageName: first.page.name },
    hash: createHash("sha256")
      .update(JSON.stringify({ fileKey: input.fileKey, ...files }))
      .digest("hex"),
    counts: {
      colors: files.tokens.filter((token) => token.kind === "color").length,
      numbers: files.tokens.filter((token) => token.kind === "number").length,
      textStyles: files.textStyles.length,
      components: files.components.length,
    },
  });
  return { ok: true, baseline: { manifest, ...files }, skipped };
}

function readTokens(items: BrandItem[], collections: Collection[]): TokenRead[] {
  const variables = new Map<string, RawVariable>();
  for (const item of items) {
    if (item.kind === "variable") {
      variables.set(item.id, item);
    }
  }
  const byId = new Map(collections.map((collection) => [collection.id, collection]));

  return items.flatMap((item): TokenRead[] => {
    switch (item.kind) {
      case "variable":
        // Variables from another library are here only so that aliases to them resolve.
        return item.remote ? [] : [variableToken(item, variables, byId)];
      case "paintStyle":
        return [
          item.color === null
            ? { skipped: `${item.name} (not a single solid color)` }
            : {
                token: {
                  kind: "color",
                  name: item.name,
                  source: "style",
                  id: item.id,
                  key: item.key,
                  collection: null,
                  scopes: ["ALL_SCOPES"],
                  webName: null,
                  defaultMode: STYLE_MODE,
                  values: { [STYLE_MODE]: toHex(item.color) },
                },
              },
        ];
      case "textStyle":
      case "component":
        return [];
      default: {
        const exhaustive: never = item;
        return exhaustive;
      }
    }
  });
}

function variableToken(
  variable: RawVariable,
  variables: Map<string, RawVariable>,
  collections: Map<string, Collection>,
): TokenRead {
  if (variable.type !== "COLOR" && variable.type !== "FLOAT") {
    return { skipped: `${variable.name} (${variable.type.toLowerCase()} variable)` };
  }
  const collection = collections.get(variable.collectionId);
  const defaultMode = collection?.modes.find((mode) => mode.id === collection.defaultModeId);
  if (collection === undefined || defaultMode === undefined) {
    return { problem: `${variable.name} belongs to a collection Figma did not return` };
  }

  const colors: Record<string, string> = {};
  const numbers: Record<string, number> = {};
  for (const mode of collection.modes) {
    const value = resolveValue(variable, mode, variables, collections);
    const color = colorSchema.safeParse(value);
    if (variable.type === "COLOR" && color.success) {
      colors[mode.name] = toHex(color.data);
    } else if (variable.type === "FLOAT" && typeof value === "number") {
      numbers[mode.name] = Math.round(value * 1000) / 1000;
    } else {
      return { problem: `${variable.name} has no usable value in the ${mode.name} mode` };
    }
  }

  const shared = {
    name: variable.name,
    source: "variable" as const,
    id: variable.id,
    key: variable.key,
    collection: collection.name,
    scopes: variable.scopes,
    webName: variable.webName,
    defaultMode: defaultMode.name,
  };
  return variable.type === "COLOR"
    ? { token: { ...shared, kind: "color", values: colors } }
    : { token: { ...shared, kind: "number", values: numbers } };
}

/** Follows aliases. The linked variable can sit in a collection with other modes. */
function resolveValue(
  start: RawVariable,
  mode: { id: string; name: string },
  variables: Map<string, RawVariable>,
  collections: Map<string, Collection>,
): unknown {
  let value = start.valuesByMode[mode.id];
  for (let depth = 0; depth < MAX_ALIAS_DEPTH; depth += 1) {
    const alias = aliasSchema.safeParse(value);
    if (!alias.success) {
      return value;
    }

    const linked = variables.get(alias.data.id);
    const collection = linked === undefined ? undefined : collections.get(linked.collectionId);
    if (linked === undefined || collection === undefined) {
      return undefined;
    }
    const sameName = collection.modes.find((entry) => entry.name === mode.name);
    value = linked.valuesByMode[sameName?.id ?? collection.defaultModeId];
  }
  return undefined;
}

function toHex(color: { r: number; g: number; b: number; a: number }): string {
  const channels = [color.r, color.g, color.b];
  if (color.a < 1) {
    channels.push(color.a);
  }
  const hex = channels.map((channel) =>
    Math.round(channel * 255)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${hex.join("").toUpperCase()}`;
}

function duplicates(label: string, items: ReadonlyArray<{ name: string }>): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of items) {
    if (seen.has(name)) {
      repeated.add(name);
    }
    seen.add(name);
  }
  return [...repeated].map((name) => `More than one ${label} is called ${name}`);
}

function byName<T extends { name: string }>(items: T[]): T[] {
  return items.toSorted((left, right) => (left.name < right.name ? -1 : 1));
}
