import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { HostFilesApi, HostKvApi, JsonValue } from "@grok/agent-sdk";
import { type BrandRead, brandReadSchema } from "../bot/lib/baseline-schema.js";
import { FakeFigma, FakeLinear } from "../bot/lib/sample-clients.js";
import { type Screen, screenSchema } from "../bot/lib/screen-schema.js";

export const REPO = "acme/storefront";

export function fakeDeps(brandRead?: unknown) {
  const saved = new Map<string, string>();
  const values = new Map<string, JsonValue>();
  const files = {
    read: async (path: string) => saved.get(path),
    write: async (path: string, data: string) => {
      saved.set(path, data);
    },
  } as unknown as HostFilesApi;
  const kv: HostKvApi = {
    get: async (key) => values.get(key),
    put: async (key, value) => {
      values.set(key, value);
    },
    delete: async (key) => {
      values.delete(key);
    },
  };
  return { figma: new FakeFigma(brandRead), linear: new FakeLinear(), files, kv, saved };
}

export async function sampleBrand(): Promise<BrandRead> {
  const path = join(import.meta.dirname, "../bot/lib/sample/brand-page.json");
  return brandReadSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

export async function sampleScreen(changes: Record<string, unknown> = {}): Promise<Screen> {
  const path = join(import.meta.dirname, "fixtures/sign-in.screen.json");
  const screen: unknown = JSON.parse(await readFile(path, "utf8"));
  return screenSchema.parse(Object.assign({}, screen, changes));
}
