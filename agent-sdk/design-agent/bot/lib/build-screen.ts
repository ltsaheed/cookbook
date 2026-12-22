import { z } from "zod";
import { readBaseline, repoScope } from "./baseline-store.js";
import { checkScreen, type ScreenIssue } from "./check-screen.js";
import { configuredRepos, designConfig, findRepo } from "./config.js";
import { drawPayload, drawResultSchema, MAX_CODE_CHARS } from "./draw-script.js";
import { figmaNodeUrl, parseFigmaUrl } from "./figma-url.js";
import type { Deps } from "./runtime.js";
import type { Screen } from "./screen-schema.js";
import { tokenCodeName } from "./token-code-name.js";

export type BuildResult =
  | {
      status: "drawn" | "already_drawn";
      simulated: boolean;
      name: string;
      version: number;
      url: string;
      baselineHash: string;
      unlinked: string[];
      clipped: string[];
      payloadFile: string;
    }
  | { status: "off_brand"; issues: ScreenIssue[]; message: string }
  | { status: "no_baseline"; message: string }
  | { status: "failed"; message: string };

const screenRecordSchema = z.object({
  name: z.string(),
  version: z.number().int(),
  url: z.string(),
  tokens: z.array(z.object({ name: z.string(), code: z.string() })),
  textStyles: z.array(z.string()),
});

export type ScreenRecord = z.infer<typeof screenRecordSchema>;

export async function buildScreen(
  deps: Pick<Deps, "figma" | "files" | "kv">,
  repo: string,
  screen: Screen,
): Promise<BuildResult> {
  const config = findRepo(repo);
  if (config === undefined) {
    return { status: "failed", message: `Unknown repository. Use one of: ${configuredRepos()}` };
  }
  const screensFile = parseFigmaUrl(config.screensFileUrl);
  if (screensFile === undefined) {
    return { status: "failed", message: "screensFileUrl in bot/lib/config.ts is not a Figma link" };
  }
  if (!deps.figma.simulated && screensFile.fileKey.startsWith("REPLACE_WITH")) {
    return { status: "failed", message: "Set screensFileUrl in bot/lib/config.ts to your file" };
  }
  const baseline = await readBaseline(deps.files, repo);
  if (baseline === undefined) {
    return { status: "no_baseline", message: "Call sync_baseline for this repository first." };
  }

  const check = checkScreen(screen, baseline);
  if (!check.ok) {
    return {
      status: "off_brand",
      issues: check.issues,
      message: "Nothing was drawn. Fix every issue with names from the baseline and try again.",
    };
  }

  const { payload, tokens, textStyles } = drawPayload({
    baseline,
    screen,
    nodes: check.nodes,
    screensFileKey: screensFile.fileKey,
    screensPage: designConfig.screensPage,
  });
  if (payload.code.length > MAX_CODE_CHARS) {
    return { status: "failed", message: "The screen is too large. Split it into smaller screens." };
  }

  const payloadFile = `design/screens/${slug(screen.name)}.payload.json`;
  await deps.files.write(payloadFile, `${JSON.stringify(payload, null, 2)}\n`, {
    scope: repoScope(repo),
  });
  const result = await deps.figma.run(payload);
  if (!result.ok) {
    return { status: "failed", message: `Figma did not draw the screen: ${result.message}` };
  }
  const drawn = drawResultSchema.safeParse(result.value);
  if (!drawn.success) {
    return { status: "failed", message: "Figma answered in a shape we do not know. Check the file." };
  }

  const url = figmaNodeUrl(screensFile.fileKey, drawn.data.nodeId);
  const record: ScreenRecord = {
    name: drawn.data.name,
    version: drawn.data.version,
    url,
    tokens: tokens.map((token) => ({
      name: token.name,
      code: tokenCodeName(token, config.stack.styling),
    })),
    textStyles: textStyles.map((style) => style.name),
  };
  await deps.kv.put(recordKey(repo, screen.name), record);

  return {
    status: drawn.data.created ? "drawn" : "already_drawn",
    simulated: deps.figma.simulated,
    name: drawn.data.name,
    version: drawn.data.version,
    url,
    baselineHash: baseline.manifest.hash,
    unlinked: drawn.data.unlinked,
    clipped: drawn.data.clipped,
    payloadFile,
  };
}

export async function readScreenRecord(
  kv: Deps["kv"],
  repo: string,
  screenName: string,
): Promise<ScreenRecord | undefined> {
  const value = await kv.get(recordKey(repo, screenName));
  return value === undefined ? undefined : screenRecordSchema.parse(value);
}

function recordKey(repo: string, screenName: string): string {
  return `screen:${repo}:${slug(screenName)}`;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
