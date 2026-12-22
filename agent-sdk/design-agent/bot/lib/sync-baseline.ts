import { type Baseline, type BrandRead, brandReadSchema } from "./baseline-schema.js";
import {
  BASELINE_FILES,
  type BaselineChanges,
  compareBaselines,
  readBaseline,
  writeBaseline,
} from "./baseline-store.js";
import { configuredRepos, findRepo } from "./config.js";
import type { IFigmaClient } from "./figma-client.js";
import { parseFigmaUrl } from "./figma-url.js";
import { normalizeBaseline } from "./normalize-baseline.js";
import { brandReadPayload } from "./read-script.js";
import type { Deps } from "./runtime.js";

export type SyncResult =
  | {
      status: "synced" | "unchanged";
      simulated: boolean;
      hash: string;
      counts: Baseline["manifest"]["counts"];
      changes: BaselineChanges;
      skipped: string[];
      files: string[];
    }
  | { status: "invalid"; problems: string[]; message: string }
  | { status: "failed"; message: string };

type BrandReads = { ok: true; reads: BrandRead[] } | { ok: false; message: string };

const MAX_PAGES = 40;

export async function syncBaseline(
  deps: Pick<Deps, "figma" | "files">,
  repo: string,
): Promise<SyncResult> {
  const config = findRepo(repo);
  if (config === undefined) {
    return { status: "failed", message: `Unknown repository. Use one of: ${configuredRepos()}` };
  }
  const brandPage = parseFigmaUrl(config.brandPageUrl);
  if (brandPage === undefined) {
    return { status: "failed", message: "brandPageUrl in bot/lib/config.ts is not a Figma link" };
  }
  if (!deps.figma.simulated && brandPage.fileKey.startsWith("REPLACE_WITH")) {
    return { status: "failed", message: "Set brandPageUrl in bot/lib/config.ts to your brand page" };
  }

  const read = await readBrandPage(deps.figma, brandPage);
  if (!read.ok) {
    return { status: "failed", message: read.message };
  }

  const result = normalizeBaseline({
    repo,
    brandPageUrl: config.brandPageUrl,
    fileKey: brandPage.fileKey,
    reads: read.reads,
  });
  if (!result.ok) {
    return {
      status: "invalid",
      problems: result.problems,
      message: "The brand page needs fixing in Figma. The last good baseline is unchanged.",
    };
  }

  const before = await readBaseline(deps.files, repo);
  const isUnchanged = before?.manifest.hash === result.baseline.manifest.hash;
  if (!isUnchanged) {
    await writeBaseline(deps.files, result.baseline);
  }
  return {
    status: isUnchanged ? "unchanged" : "synced",
    simulated: deps.figma.simulated,
    hash: result.baseline.manifest.hash,
    counts: result.baseline.manifest.counts,
    changes: compareBaselines(before, result.baseline),
    skipped: result.skipped,
    files: [...BASELINE_FILES],
  };
}

async function readBrandPage(
  figma: IFigmaClient,
  brandPage: { fileKey: string; nodeId: string | null },
): Promise<BrandReads> {
  const reads: BrandRead[] = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await figma.run(brandReadPayload(brandPage, offset));
    if (!result.ok) {
      return { ok: false, message: `Could not read the brand page: ${result.message}` };
    }
    const parsed = brandReadSchema.safeParse(result.value);
    if (!parsed.success) {
      return { ok: false, message: "Figma returned the brand page in a shape we do not know" };
    }

    reads.push(parsed.data);
    if (parsed.data.next === null) {
      return { ok: true, reads };
    }
    offset = parsed.data.next;
  }
  return { ok: false, message: "The brand page is too large to read" };
}
