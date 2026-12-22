import { z } from "zod";

const nodeId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const tokenName = z.string().min(1).max(200);
const width = z
  .union([z.enum(["hug", "fill"]), z.number().int().min(1).max(4000)])
  .describe('"hug", "fill", or a whole number of pixels. Widths are layout, not brand values.');

const placement = {
  id: nodeId.describe("Unique name for this node, such as sign-in-form."),
  parent: nodeId.describe('Id of an earlier frame, or "root".'),
};

const frameNode = z.object({
  ...placement,
  kind: z.literal("frame"),
  direction: z.enum(["row", "column"]),
  width: width.default("fill"),
  align: z.enum(["start", "center", "end"]).default("start"),
  distribute: z.enum(["start", "center", "end", "space-between"]).default("start"),
  gap: tokenName.optional().describe("Number token for the space between children."),
  padding: tokenName.optional().describe("Number token for the space inside all four edges."),
  radius: tokenName.optional().describe("Number token for the corners."),
  fill: tokenName.optional().describe("Color token for the background."),
  border: tokenName.optional().describe("Color token for a 1 pixel border."),
});

const textNode = z.object({
  ...placement,
  kind: z.literal("text"),
  text: z.string().min(1).max(600),
  style: tokenName.describe("Name of a brand text style."),
  color: tokenName.describe("Color token for the text."),
  width: width.optional(),
});

const componentNode = z.object({
  ...placement,
  kind: z.literal("component"),
  component: tokenName.describe("Name of a brand component."),
  properties: z
    .record(z.string(), z.union([z.string().max(600), z.boolean()]))
    .default({})
    .describe("Property names and values as read_baseline lists them."),
  width: width.optional(),
});

export const screenSchema = z.object({
  name: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ()&,-]{0,79}$/)
    .describe("Screen name, such as Sign in. Reuse the name to draw a new version."),
  width: z.number().int().min(240).max(3840).describe("Screen width in pixels."),
  minHeight: z.number().int().min(100).max(8000).default(800),
  mode: z.string().max(80).optional().describe("Brand mode, such as Dark."),
  background: tokenName.describe("Color token for the screen background."),
  padding: tokenName.optional(),
  gap: tokenName.optional(),
  align: z.enum(["start", "center", "end"]).default("start"),
  distribute: z.enum(["start", "center", "end"]).default("start"),
  nodes: z
    .array(z.discriminatedUnion("kind", [frameNode, textNode, componentNode]))
    .min(1)
    .max(150)
    .describe("Every node on the screen. List a frame before the nodes inside it."),
});

export type Screen = z.output<typeof screenSchema>;
export type ScreenNode = Screen["nodes"][number];
export type FrameNode = Extract<ScreenNode, { kind: "frame" }>;
export type ComponentNode = Extract<ScreenNode, { kind: "component" }>;
export type NodeWidth = z.output<typeof width>;
