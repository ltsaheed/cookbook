import type { HostFilesApi, HostFilesScope } from "@grok/agent-sdk";
import {
  type Baseline,
  componentsFileSchema,
  fontsFileSchema,
  manifestSchema,
  tokensFileSchema,
} from "./baseline-schema.js";

export type BaselineChanges = { added: string[]; removed: string[]; changed: string[] };

export const BASELINE_DIR = "design/brand";

const FILES = {
  tokens: `${BASELINE_DIR}/tokens.json`,
  fonts: `${BASELINE_DIR}/fonts.json`,
  components: `${BASELINE_DIR}/components.json`,
  manifest: `${BASELINE_DIR}/manifest.json`,
} as const;

export const BASELINE_FILES: readonly string[] = Object.values(FILES);

/** Every session of the agent shares one baseline per repository. */
export function repoScope(repo: string): HostFilesScope {
  return { kind: "deployment", partition: repo.replace("/", "--") };
}

export async function readBaseline(
  files: HostFilesApi,
  repo: string,
): Promise<Baseline | undefined> {
  const scope = repoScope(repo);
  const [tokens, fonts, components, manifest] = await Promise.all([
    files.read(FILES.tokens, { scope }),
    files.read(FILES.fonts, { scope }),
    files.read(FILES.components, { scope }),
    files.read(FILES.manifest, { scope }),
  ]);
  if (
    tokens === undefined ||
    fonts === undefined ||
    components === undefined ||
    manifest === undefined
  ) {
    return undefined;
  }

  return {
    manifest: manifestSchema.parse(JSON.parse(manifest)),
    tokens: tokensFileSchema.parse(JSON.parse(tokens)).tokens,
    textStyles: fontsFileSchema.parse(JSON.parse(fonts)).textStyles,
    components: componentsFileSchema.parse(JSON.parse(components)).components,
  };
}

export async function writeBaseline(files: HostFilesApi, baseline: Baseline): Promise<void> {
  const scope = repoScope(baseline.manifest.repo);
  await Promise.all([
    files.write(FILES.tokens, toJson({ tokens: baseline.tokens }), { scope }),
    files.write(FILES.fonts, toJson({ textStyles: baseline.textStyles }), { scope }),
    files.write(FILES.components, toJson({ components: baseline.components }), { scope }),
  ]);

  // Last, so a new hash never describes files that failed to save.
  await files.write(FILES.manifest, toJson(baseline.manifest), { scope });
}

export function compareBaselines(before: Baseline | undefined, after: Baseline): BaselineChanges {
  const old = entries(before);
  const current = entries(after);
  return {
    added: [...current.keys()].filter((name) => !old.has(name)),
    removed: [...old.keys()].filter((name) => !current.has(name)),
    changed: [...current].flatMap(([name, value]) =>
      old.has(name) && old.get(name) !== value ? [name] : [],
    ),
  };
}

function entries(baseline: Baseline | undefined): Map<string, string> {
  if (baseline === undefined) {
    return new Map();
  }
  return new Map(
    [...baseline.tokens, ...baseline.textStyles, ...baseline.components].map((item) => [
      item.name,
      JSON.stringify(item),
    ]),
  );
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
