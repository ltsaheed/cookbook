import { createHash } from "node:crypto";
import { z } from "zod";
import type { Baseline, BrandTextStyle, BrandToken } from "./baseline-schema.js";
import type { PlannedNode } from "./check-screen.js";
import type { FigmaPayload } from "./figma-client.js";
import type { Screen } from "./screen-schema.js";

export type DrawInput = {
  baseline: Baseline;
  screen: Screen;
  nodes: PlannedNode[];
  screensFileKey: string;
  screensPage: string;
};

export type Drawing = {
  payload: FigmaPayload;
  tokens: BrandToken[];
  textStyles: BrandTextStyle[];
};

export const DRAW_DESCRIPTION = "Draw one on-brand screen on the agent's own page.";

/** Figma's limit for one script. */
export const MAX_CODE_CHARS = 50_000;

export const drawResultSchema = z.object({
  nodeId: z.string(),
  name: z.string(),
  version: z.number().int(),
  created: z.boolean(),
  unlinked: z.array(z.string()),
  clipped: z.array(z.string()),
});

const DRAW_BODY = `
const load = async (entry, local, remote) => {
  if (PLAN.sameFile) {
    const found = await local(entry.id);
    if (!found) throw new Error(entry.name + " is no longer in the brand file. Sync the baseline again.");
    return found;
  }
  try { return await remote(entry.key); } catch { return null; }
};

const unlinked = [];
const tokens = {};
for (const token of PLAN.tokens) {
  const found = token.source === "variable"
    ? await load(token, (id) => figma.variables.getVariableByIdAsync(id), (key) => figma.variables.importVariableByKeyAsync(key))
    : await load(token, (id) => figma.getStyleByIdAsync(id), (key) => figma.importStyleByKeyAsync(key));
  if (!found) unlinked.push(token.name);
  tokens[token.name] = { ...token, found };
}
const styles = {};
for (const style of PLAN.textStyles) {
  const found = await load(style, (id) => figma.getStyleByIdAsync(id), (key) => figma.importStyleByKeyAsync(key));
  if (!found) unlinked.push(style.name);
  await figma.loadFontAsync({ family: style.fontFamily, style: style.fontStyle });
  styles[style.name] = { ...style, found };
}
const components = {};
for (const component of PLAN.components) {
  const found = await load(component, (id) => figma.getNodeByIdAsync(id), (key) =>
    component.type === "COMPONENT_SET" ? figma.importComponentSetByKeyAsync(key) : figma.importComponentByKeyAsync(key));
  if (!found) throw new Error("The component " + component.name + " is not published, so Figma cannot use it in another file");
  components[component.name] = found;
}

let page = figma.root.children.find((entry) => entry.name === PLAN.page);
if (!page) {
  page = figma.createPage();
  page.name = PLAN.page;
}
await figma.setCurrentPageAsync(page);

const tag = (node, key) => node.getSharedPluginData("design_agent", key);
const earlier = page.children.filter((node) => tag(node, "screen") === PLAN.screen);
const same = earlier.find((node) => tag(node, "hash") === PLAN.hash);
if (same) {
  return { nodeId: same.id, name: same.name, version: Number(tag(same, "version")), created: false, unlinked, clipped: [] };
}
const version = Math.max(0, ...earlier.map((node) => Number(tag(node, "version")))) + 1;
const right = page.children.reduce((edge, node) => Math.max(edge, node.x + node.width), -80);

const applyColor = async (node, field, name) => {
  const token = tokens[name];
  if (token.found && token.source === "style") {
    await (field === "fills" ? node.setFillStyleIdAsync(token.found.id) : node.setStrokeStyleIdAsync(token.found.id));
    return;
  }
  const hex = token.value.slice(1);
  const channel = (at) => parseInt(hex.slice(at, at + 2), 16) / 255;
  const paint = {
    type: "SOLID", color: { r: channel(0), g: channel(2), b: channel(4) },
    opacity: hex.length === 8 ? channel(6) : 1,
  };
  node[field] = [token.found ? figma.variables.setBoundVariableForPaint(paint, "color", token.found) : paint];
};
const applyNumber = (node, fields, name) => {
  if (!name) return;
  for (const field of fields) {
    if (tokens[name].found) node.setBoundVariable(field, tokens[name].found);
    else node[field] = tokens[name].value;
  }
};
const PADDING = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
const CORNERS = ["topLeftRadius", "topRightRadius", "bottomLeftRadius", "bottomRightRadius"];
const AXIS = { start: "MIN", center: "CENTER", end: "MAX", "space-between": "SPACE_BETWEEN" };
const applyLayout = (node, spec) => {
  applyNumber(node, ["itemSpacing"], spec.gap);
  applyNumber(node, PADDING, spec.padding);
  node.counterAxisAlignItems = AXIS[spec.align];
  node.primaryAxisAlignItems = AXIS[spec.distribute];
};
const applyWidth = (node, width) => {
  if (width === undefined) return;
  if (typeof width === "number") {
    node.resize(width, node.height);
    node.layoutSizingHorizontal = "FIXED";
    if ("layoutMode" in node && node.layoutMode !== "NONE") node.layoutSizingVertical = "HUG";
    return;
  }
  node.layoutSizingHorizontal = width === "fill" ? "FILL" : "HUG";
};

const drawFrame = async (spec, parent) => {
  const node = figma.createAutoLayout(spec.direction === "row" ? "HORIZONTAL" : "VERTICAL", { name: spec.id });
  parent.appendChild(node);
  node.fills = [];
  if (spec.fill) await applyColor(node, "fills", spec.fill);
  if (spec.border) await applyColor(node, "strokes", spec.border);
  applyLayout(node, spec);
  applyNumber(node, CORNERS, spec.radius);
  applyWidth(node, spec.width);
  return node;
};
const drawText = async (spec, parent) => {
  const style = styles[spec.style];
  const node = figma.createText();
  node.name = spec.id;
  node.fontName = { family: style.fontFamily, style: style.fontStyle };
  if (style.found) {
    await node.setTextStyleIdAsync(style.found.id);
  } else {
    node.fontSize = style.fontSize;
    node.lineHeight = style.lineHeight;
    node.letterSpacing = style.letterSpacing;
  }
  node.characters = spec.text;
  await applyColor(node, "fills", spec.color);
  parent.appendChild(node);
  if (spec.width !== "hug") node.textAutoResize = "HEIGHT";
  applyWidth(node, spec.width);
  return node;
};
const drawComponent = async (spec, parent) => {
  const main = components[spec.component];
  const node = (main.type === "COMPONENT_SET" ? main.defaultVariant : main).createInstance();
  node.name = spec.id;
  parent.appendChild(node);
  const fonts = node.findAllWithCriteria({ types: ["TEXT"] })
    .flatMap((text) => text.characters === "" ? [text.fontName] : text.getRangeAllFontNames(0, text.characters.length));
  await Promise.all(fonts.map((font) => figma.loadFontAsync(font)));
  node.setProperties(spec.figmaProperties);
  applyWidth(node, spec.width);
  return node;
};

const root = figma.createAutoLayout("VERTICAL", { name: PLAN.screen + " v" + version });
page.appendChild(root);
root.resize(PLAN.root.width, PLAN.root.minHeight);
root.layoutSizingHorizontal = "FIXED";
root.layoutSizingVertical = "HUG";
root.minHeight = PLAN.root.minHeight;
root.x = right + 80;
root.y = 0;
await applyColor(root, "fills", PLAN.root.background);
applyLayout(root, PLAN.root);

const drawn = { root };
const draw = { frame: drawFrame, text: drawText, component: drawComponent };
for (const spec of PLAN.nodes) drawn[spec.id] = await draw[spec.kind](spec, drawn[spec.parent]);

if (PLAN.mode) {
  const done = new Set();
  for (const token of Object.values(tokens)) {
    if (!token.found || token.source !== "variable" || done.has(token.found.variableCollectionId)) continue;
    done.add(token.found.variableCollectionId);
    const collection = await figma.variables.getVariableCollectionByIdAsync(token.found.variableCollectionId);
    const mode = collection?.modes.find((entry) => entry.name === PLAN.mode);
    if (mode) root.setExplicitVariableModeForCollection(collection, mode.modeId);
  }
}

root.setSharedPluginData("design_agent", "screen", PLAN.screen);
root.setSharedPluginData("design_agent", "hash", PLAN.hash);
root.setSharedPluginData("design_agent", "version", String(version));

const edge = root.absoluteBoundingBox.x + root.width + 0.5;
const clipped = PLAN.nodes.map((spec) => spec.id).filter((id) => {
  const box = drawn[id].absoluteBoundingBox;
  return box.x + box.width > edge;
});
return { nodeId: root.id, name: root.name, version, created: true, unlinked, clipped };
`;

export function drawPayload(input: DrawInput): Drawing {
  const { baseline, screen } = input;
  const names = usedNames(screen, input.nodes);
  const tokens = baseline.tokens.filter((token) => names.has(token.name));
  const textStyles = baseline.textStyles.filter((style) =>
    input.nodes.some((node) => node.kind === "text" && node.style === style.name),
  );
  const components = baseline.components.filter((component) =>
    input.nodes.some((node) => node.kind === "component" && node.component === component.name),
  );

  const { name, nodes: _nodes, mode, ...root } = screen;
  const plan = {
    page: input.screensPage,
    screen: name,
    sameFile: input.screensFileKey === baseline.manifest.brandPage.fileKey,
    mode: mode ?? null,
    tokens: tokens.map((token) => ({
      name: token.name,
      source: token.source,
      id: token.id,
      key: token.key,
      value: tokenValue(token, mode),
    })),
    textStyles,
    components: components.map(({ name: component, id, key, type }) => ({
      name: component,
      id,
      key,
      type,
    })),
    root,
    nodes: input.nodes,
  };
  const hash = createHash("sha256").update(JSON.stringify(plan)).digest("hex");

  return {
    payload: {
      fileKey: input.screensFileKey,
      description: DRAW_DESCRIPTION,
      skillNames: "figma-use",
      // The model's words reach the script only as JSON data, never as code.
      code: `const PLAN = ${JSON.stringify({ ...plan, hash })};\n${DRAW_BODY}`,
    },
    tokens,
    textStyles,
  };
}

function tokenValue(token: BrandToken, mode: string | undefined): string | number {
  const value = mode === undefined ? undefined : token.values[mode];
  const fallback = value ?? token.values[token.defaultMode];
  if (fallback === undefined) {
    throw new Error(`${token.name} has no value in its default mode`);
  }
  return fallback;
}

function usedNames(screen: Screen, nodes: readonly PlannedNode[]): Set<string> {
  const names = [screen.background, screen.padding, screen.gap];
  for (const node of nodes) {
    switch (node.kind) {
      case "frame":
        names.push(node.fill, node.border, node.gap, node.padding, node.radius);
        break;
      case "text":
        names.push(node.color);
        break;
      case "component":
        break;
      default: {
        const exhaustive: never = node;
        return exhaustive;
      }
    }
  }
  return new Set(names.filter((name) => name !== undefined));
}
