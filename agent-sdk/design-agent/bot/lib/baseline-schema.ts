import { z } from "zod";

const rawVariable = z.object({
  kind: z.literal("variable"),
  id: z.string(),
  key: z.string(),
  name: z.string(),
  type: z.string(),
  remote: z.boolean(),
  collectionId: z.string(),
  scopes: z.array(z.string()),
  webName: z.string().nullable(),
  // The shape depends on the type. normalize-baseline.ts reads the ones it knows.
  valuesByMode: z.record(z.string(), z.unknown()),
});

const rawPaintStyle = z.object({
  kind: z.literal("paintStyle"),
  id: z.string(),
  key: z.string(),
  name: z.string(),
  color: z.object({ r: z.number(), g: z.number(), b: z.number(), a: z.number() }).nullable(),
});

const measure = z.object({ unit: z.string(), value: z.number().optional() });

const rawTextStyle = z.object({
  kind: z.literal("textStyle"),
  id: z.string(),
  key: z.string(),
  name: z.string(),
  fontFamily: z.string(),
  fontStyle: z.string(),
  fontSize: z.number().positive(),
  lineHeight: measure,
  letterSpacing: measure,
});

const componentProperty = z.object({
  key: z.string(),
  type: z.string(),
  defaultValue: z.union([z.string(), z.boolean()]),
  options: z.array(z.string()),
});

const rawComponent = z.object({
  kind: z.literal("component"),
  id: z.string(),
  key: z.string(),
  name: z.string(),
  type: z.enum(["COMPONENT", "COMPONENT_SET"]),
  description: z.string(),
  published: z.boolean(),
  properties: z.array(componentProperty),
});

export const brandReadSchema = z.object({
  page: z.object({ id: z.string(), name: z.string() }),
  collections: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      defaultModeId: z.string(),
      modes: z.array(z.object({ id: z.string(), name: z.string() })),
    }),
  ),
  items: z.array(
    z.discriminatedUnion("kind", [rawVariable, rawPaintStyle, rawTextStyle, rawComponent]),
  ),
  next: z.number().int().nullable(),
});

export type BrandRead = z.infer<typeof brandReadSchema>;
export type RawVariable = z.infer<typeof rawVariable>;

const hexColor = z.string().regex(/^#[0-9A-F]{6}(?:[0-9A-F]{2})?$/);

const tokenBase = {
  name: z.string().min(1),
  source: z.enum(["variable", "style"]),
  id: z.string().min(1),
  key: z.string().min(1),
  collection: z.string().nullable(),
  scopes: z.array(z.string()),
  webName: z.string().nullable(),
  defaultMode: z.string(),
};

const tokenSchema = z.discriminatedUnion("kind", [
  z.object({
    ...tokenBase,
    kind: z.literal("color"),
    values: z.record(z.string(), hexColor),
  }),
  z.object({
    ...tokenBase,
    kind: z.literal("number"),
    values: z.record(z.string(), z.number().finite()),
  }),
]);

const textStyleSchema = rawTextStyle.omit({ kind: true });

const componentSchema = rawComponent.omit({ kind: true });

export const tokensFileSchema = z.object({ tokens: z.array(tokenSchema).min(1) });
export const fontsFileSchema = z.object({ textStyles: z.array(textStyleSchema).min(1) });
export const componentsFileSchema = z.object({ components: z.array(componentSchema) });
export const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  repo: z.string(),
  brandPage: z.object({ url: z.string(), fileKey: z.string(), pageName: z.string() }),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  counts: z.object({
    colors: z.number(),
    numbers: z.number(),
    textStyles: z.number(),
    components: z.number(),
  }),
});

export type BrandToken = z.infer<typeof tokenSchema>;
export type BrandTextStyle = z.infer<typeof textStyleSchema>;
export type BrandComponent = z.infer<typeof componentSchema>;
export type BrandManifest = z.infer<typeof manifestSchema>;

export type Baseline = {
  manifest: BrandManifest;
  tokens: BrandToken[];
  textStyles: BrandTextStyle[];
  components: BrandComponent[];
};
