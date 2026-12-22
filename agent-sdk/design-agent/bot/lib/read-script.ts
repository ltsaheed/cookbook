import type { FigmaLocation } from "./figma-url.js";
import type { FigmaPayload } from "./figma-client.js";

export const READ_DESCRIPTION = "Read-only: list the brand page's tokens, text styles and components.";

// Figma refuses a script result over 64,000 bytes, so a large brand is read in pages.
const MAX_RESULT_BYTES = 48_000;

const READ_BODY = `
const target = INPUT.nodeId === null ? figma.root.children[0] : await figma.getNodeByIdAsync(INPUT.nodeId);
let page = target;
while (page && page.type !== "PAGE") page = page.parent;
if (!page) throw new Error("The brand page link does not point at a page in this file");
await figma.setCurrentPageAsync(page);

const [collections, variables, paintStyles, textStyles] = await Promise.all([
  figma.variables.getLocalVariableCollectionsAsync(),
  figma.variables.getLocalVariablesAsync(),
  figma.getLocalPaintStylesAsync(),
  figma.getLocalTextStylesAsync(),
]);

const knownVariables = new Set(variables.map((variable) => variable.id));
const knownCollections = new Set(collections.map((collection) => collection.id));
for (let index = 0; index < variables.length; index += 1) {
  for (const value of Object.values(variables[index].valuesByMode)) {
    if (value?.type !== "VARIABLE_ALIAS" || knownVariables.has(value.id)) continue;
    knownVariables.add(value.id);
    const linked = await figma.variables.getVariableByIdAsync(value.id);
    if (!linked) continue;
    variables.push(linked);
    if (knownCollections.has(linked.variableCollectionId)) continue;
    knownCollections.add(linked.variableCollectionId);
    const collection = await figma.variables.getVariableCollectionByIdAsync(linked.variableCollectionId);
    if (collection) collections.push(collection);
  }
}

const components = page
  .findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] })
  .filter((node) => node.parent?.type !== "COMPONENT_SET");

const readVariable = (variable) => ({
  kind: "variable", id: variable.id, key: variable.key, name: variable.name,
  type: variable.resolvedType, remote: variable.remote, collectionId: variable.variableCollectionId,
  scopes: variable.scopes, webName: variable.codeSyntax?.WEB ?? null, valuesByMode: variable.valuesByMode,
});
const readPaintStyle = (style) => {
  const paint = style.paints.length === 1 && style.paints[0].type === "SOLID" ? style.paints[0] : null;
  return {
    kind: "paintStyle", id: style.id, key: style.key, name: style.name,
    color: paint ? { ...paint.color, a: paint.opacity ?? 1 } : null,
  };
};
const readTextStyle = (style) => ({
  kind: "textStyle", id: style.id, key: style.key, name: style.name,
  fontFamily: style.fontName.family, fontStyle: style.fontName.style, fontSize: style.fontSize,
  lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
});
const readComponent = async (node) => ({
  kind: "component", id: node.id, key: node.key, name: node.name, type: node.type,
  description: node.description, published: (await node.getPublishStatusAsync()) !== "UNPUBLISHED",
  properties: Object.entries(node.componentPropertyDefinitions).map(([key, value]) => ({
    key, type: value.type, defaultValue: value.defaultValue, options: value.variantOptions ?? [],
  })),
});

const readers = [
  ...variables.map((item) => () => readVariable(item)),
  ...paintStyles.map((item) => () => readPaintStyle(item)),
  ...textStyles.map((item) => () => readTextStyle(item)),
  ...components.map((item) => () => readComponent(item)),
];
const result = {
  page: { id: page.id, name: page.name },
  collections: collections.map((item) => ({
    id: item.id, name: item.name, defaultModeId: item.defaultModeId,
    modes: item.modes.map((mode) => ({ id: mode.modeId, name: mode.name })),
  })),
  items: [],
  next: null,
};
let size = JSON.stringify(result).length;
for (let index = INPUT.offset; index < readers.length; index += 1) {
  const item = await readers[index]();
  size += JSON.stringify(item).length * 1.1;
  if (size > INPUT.maxBytes && result.items.length > 0) {
    result.next = index;
    break;
  }
  result.items.push(item);
}
return result;
`;

export function brandReadPayload(brandPage: FigmaLocation, offset: number): FigmaPayload {
  const input = { nodeId: brandPage.nodeId, offset, maxBytes: MAX_RESULT_BYTES };
  return {
    fileKey: brandPage.fileKey,
    description: READ_DESCRIPTION,
    skillNames: "figma-use",
    code: `const INPUT = ${JSON.stringify(input)};\n${READ_BODY}`,
  };
}
