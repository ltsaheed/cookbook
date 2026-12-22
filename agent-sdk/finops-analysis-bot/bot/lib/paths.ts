import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function projectRoot(): string {
  return path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
}

export function isDirectRun(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return pathToFileURL(path.resolve(entry)).href === metaUrl;
}
