import type { Baseline, BrandComponent, BrandToken } from "./baseline-schema.js";
import type { ComponentNode, NodeWidth, Screen, ScreenNode } from "./screen-schema.js";

export type ScreenIssue = {
  node: string;
  field: string;
  value: string;
  problem: string;
  use: string[];
};

/** Property values keyed the way Figma keys them, such as "Label#1:0". */
export type PlannedNode = ScreenNode & { figmaProperties?: Record<string, string | boolean> };

export type CheckResult = { ok: true; nodes: PlannedNode[] } | { ok: false; issues: ScreenIssue[] };

type TokenUse = "fill" | "text" | "border" | "space" | "radius";
type ParentLayout = { direction: "row" | "column"; width: NodeWidth };

const ROOT = "root";
const MAX_SUGGESTIONS = 8;

// Figma lets a designer limit where a variable may be used. The agent follows the same limits.
const SCOPES: Record<TokenUse, { kind: BrandToken["kind"]; scopes: string[] }> = {
  fill: { kind: "color", scopes: ["ALL_SCOPES", "ALL_FILLS", "FRAME_FILL"] },
  text: { kind: "color", scopes: ["ALL_SCOPES", "ALL_FILLS", "TEXT_FILL"] },
  border: { kind: "color", scopes: ["ALL_SCOPES", "STROKE_COLOR"] },
  space: { kind: "number", scopes: ["ALL_SCOPES", "GAP"] },
  radius: { kind: "number", scopes: ["ALL_SCOPES", "CORNER_RADIUS"] },
};

export function checkScreen(screen: Screen, baseline: Baseline): CheckResult {
  const issues: ScreenIssue[] = [];
  const checkToken = (
    node: string,
    field: string,
    value: string | undefined,
    use: TokenUse,
  ): void => {
    const issue = value === undefined ? undefined : tokenIssue(value, use, baseline.tokens);
    if (issue !== undefined && value !== undefined) {
      issues.push({ node, field, value, ...issue });
    }
  };

  checkToken(ROOT, "background", screen.background, "fill");
  checkToken(ROOT, "padding", screen.padding, "space");
  checkToken(ROOT, "gap", screen.gap, "space");
  if (screen.mode !== undefined) {
    const modes = brandModes(baseline.tokens);
    if (!modes.includes(screen.mode)) {
      issues.push({
        node: ROOT,
        field: "mode",
        value: screen.mode,
        problem: "The brand has no mode with this name",
        use: modes,
      });
    }
  }

  const frames = new Map<string, ParentLayout>([
    [ROOT, { direction: "column", width: screen.width }],
  ]);
  const seen = new Set([ROOT]);
  const nodes: PlannedNode[] = [];
  for (const node of screen.nodes) {
    const parent = frames.get(node.parent);
    issues.push(...placementIssues(node, parent, seen));
    seen.add(node.id);

    switch (node.kind) {
      case "frame":
        frames.set(node.id, { direction: node.direction, width: node.width });
        checkToken(node.id, "fill", node.fill, "fill");
        checkToken(node.id, "border", node.border, "border");
        checkToken(node.id, "gap", node.gap, "space");
        checkToken(node.id, "padding", node.padding, "space");
        checkToken(node.id, "radius", node.radius, "radius");
        nodes.push(node);
        break;
      case "text": {
        checkToken(node.id, "color", node.color, "text");
        const styles = baseline.textStyles.map((style) => style.name);
        if (!styles.includes(node.style)) {
          issues.push({
            node: node.id,
            field: "style",
            value: node.style,
            problem: "Not a text style on the brand page",
            use: styles.slice(0, MAX_SUGGESTIONS),
          });
        }
        nodes.push({ ...node, width: node.width ?? defaultTextWidth(parent) });
        break;
      }
      case "component": {
        const planned = checkComponent(node, baseline);
        issues.push(...planned.issues);
        nodes.push({ ...node, figmaProperties: planned.properties });
        break;
      }
      default: {
        const exhaustive: never = node;
        return exhaustive;
      }
    }
  }

  return issues.length === 0 ? { ok: true, nodes } : { ok: false, issues };
}

export function brandModes(tokens: readonly BrandToken[]): string[] {
  return [...new Set(tokens.flatMap((token) => Object.keys(token.values)))];
}

/** "Label#1:0" is how Figma stores a property that people see as "Label". */
export function propertyName(key: string): string {
  return key.replace(/#\d+:\d+$/, "");
}

function placementIssues(
  node: ScreenNode,
  parent: ParentLayout | undefined,
  seen: ReadonlySet<string>,
): ScreenIssue[] {
  const issues: ScreenIssue[] = [];
  if (seen.has(node.id)) {
    issues.push({
      node: node.id,
      field: "id",
      value: node.id,
      problem: "Another node already has this id",
      use: [],
    });
  }
  if (parent === undefined) {
    issues.push({
      node: node.id,
      field: "parent",
      value: node.parent,
      problem: "Not an earlier frame on this screen",
      use: [ROOT],
    });
  }
  if (parent?.width === "hug" && node.width === "fill") {
    issues.push({
      node: node.id,
      field: "width",
      value: "fill",
      problem: "Its parent hugs its content, so there is no width to fill",
      use: ["hug"],
    });
  }
  return issues;
}

function tokenIssue(
  value: string,
  use: TokenUse,
  tokens: readonly BrandToken[],
): Pick<ScreenIssue, "problem" | "use"> | undefined {
  const rule = SCOPES[use];
  const allowed = tokens.filter(
    (token) =>
      token.kind === rule.kind && token.scopes.some((scope) => rule.scopes.includes(scope)),
  );
  if (allowed.some((token) => token.name === value)) {
    return undefined;
  }

  const raw = value.trim().toUpperCase().replace(/PX$/, "");
  const sameValue = allowed.filter((token) =>
    Object.values(token.values).some((entry) => String(entry).toUpperCase() === raw),
  );
  const suggestions = sameValue.length > 0 ? sameValue : allowed;
  return {
    problem: tokens.some((token) => token.name === value)
      ? `The brand does not allow this token for ${use}`
      : "Not a token on the brand page",
    use: suggestions.slice(0, MAX_SUGGESTIONS).map((token) => token.name),
  };
}

function checkComponent(
  node: ComponentNode,
  baseline: Baseline,
): { properties: Record<string, string | boolean>; issues: ScreenIssue[] } {
  const component = baseline.components.find((entry) => entry.name === node.component);
  if (component === undefined) {
    const names = baseline.components.map((entry) => entry.name).slice(0, MAX_SUGGESTIONS);
    const issue = {
      node: node.id,
      field: "component",
      value: node.component,
      problem: "Not a component on the brand page",
      use: names,
    };
    return { properties: {}, issues: [issue] };
  }

  const properties: Record<string, string | boolean> = {};
  const issues: ScreenIssue[] = [];
  for (const [name, value] of Object.entries(node.properties)) {
    const property = component.properties.find((entry) => propertyName(entry.key) === name);
    const problem = propertyProblem(property, value);
    if (property === undefined || problem !== undefined) {
      issues.push({
        node: node.id,
        field: `properties.${name}`,
        value: String(value),
        problem: problem ?? `${component.name} has no property with this name`,
        use: property?.options ?? component.properties.map((entry) => propertyName(entry.key)),
      });
      continue;
    }
    properties[property.key] = value;
  }
  return { properties, issues };
}

function propertyProblem(
  property: BrandComponent["properties"][number] | undefined,
  value: string | boolean,
): string | undefined {
  switch (property?.type) {
    case undefined:
      return undefined;
    case "TEXT":
      return typeof value === "string" ? undefined : "This property takes text";
    case "BOOLEAN":
      return typeof value === "boolean" ? undefined : "This property takes true or false";
    case "VARIANT":
      return typeof value === "string" && property?.options.includes(value) === true
        ? undefined
        : "Not one of the component's variants";
    default:
      return "This agent cannot set this kind of property";
  }
}

function defaultTextWidth(parent: ParentLayout | undefined): NodeWidth {
  return parent?.direction === "column" && parent.width !== "hug" ? "fill" : "hug";
}
