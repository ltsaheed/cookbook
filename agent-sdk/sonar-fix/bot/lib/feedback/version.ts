import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { z } from "zod";

const HASH_CHARS = 12;

const packageSchema = z.object({ version: z.string() });

const versions = new Map<string, Promise<string>>();

/**
 * `<package version>+<hash of bot/>`. The hash changes with any prompt, code or config edit, so
 * scores can be compared before and after a change without anyone bumping a version number.
 */
export function readAgentVersion(projectDir: string): Promise<string> {
  let version = versions.get(projectDir);
  if (version === undefined) {
    version = computeVersion(projectDir);
    versions.set(projectDir, version);
  }
  return version;
}

async function computeVersion(projectDir: string): Promise<string> {
  const manifest = await readFile(join(projectDir, "package.json"), "utf8");
  const { version } = packageSchema.parse(JSON.parse(manifest));

  const botDir = join(projectDir, "bot");
  const entries = await readdir(botDir, { recursive: true, withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();

  const hash = createHash("sha256");
  for (const path of paths) {
    hash.update(`${relative(botDir, path)}\0`).update(await readFile(path)).update("\0");
  }

  return `${version}+${hash.digest("hex").slice(0, HASH_CHARS)}`;
}
