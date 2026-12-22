import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type BrandRead, brandReadSchema } from "../bot/lib/baseline-schema.js";
import { readBaseline } from "../bot/lib/baseline-store.js";
import type { FigmaPayload, IFigmaClient } from "../bot/lib/figma-client.js";
import { figmaNodeUrl, parseFigmaUrl } from "../bot/lib/figma-url.js";
import { normalizeBaseline } from "../bot/lib/normalize-baseline.js";
import { syncBaseline } from "../bot/lib/sync-baseline.js";
import { tokenCodeName } from "../bot/lib/token-code-name.js";
import { fakeDeps, REPO, sampleBrand } from "./helpers.js";

type Item = BrandRead["items"][number];

function normalize(brand: BrandRead) {
  return normalizeBaseline({ repo: REPO, brandPageUrl: "url", fileKey: "FILE", reads: [brand] });
}

function changeItem(brand: BrandRead, name: string, change: Partial<Item>): BrandRead {
  return brandReadSchema.parse({
    ...brand,
    items: brand.items.map((item) => (item.name === name ? { ...item, ...change } : item)),
  });
}

describe("parseFigmaUrl", () => {
  it("reads file, branch and page from design links", () => {
    assert.deepEqual(parseFigmaUrl("https://www.figma.com/design/abc/Brand?node-id=1-2&t=x"), {
      fileKey: "abc",
      nodeId: "1:2",
    });
    assert.deepEqual(parseFigmaUrl("https://figma.com/design/abc/branch/def/Brand"), {
      fileKey: "def",
      nodeId: null,
    });
    assert.equal(figmaNodeUrl("abc", "1:2"), "https://www.figma.com/design/abc?node-id=1-2");
  });

  it("refuses anything else", () => {
    for (const url of [
      "not a link",
      "http://www.figma.com/design/abc",
      "https://figma.com.example.com/design/abc",
      "https://www.figma.com/board/abc",
      "https://www.figma.com/design/abc?node-id=1);x(",
    ]) {
      assert.equal(parseFigmaUrl(url), undefined, url);
    }
  });
});

describe("normalizeBaseline", () => {
  it("keeps exact values for every mode and follows aliases", async () => {
    const result = normalize(await sampleBrand());
    assert.ok(result.ok);

    const { tokens, manifest } = result.baseline;
    const accent = tokens.find((token) => token.name === "color/accent/default");
    const alias = tokens.find((token) => token.name === "color/brand/primary");
    assert.deepEqual(accent?.values, { Light: "#0B6E6E", Dark: "#0F8A8A" });
    assert.deepEqual(alias?.values, accent?.values);
    assert.deepEqual(tokens.find((token) => token.name === "space/md")?.values, { Base: 16 });
    assert.deepEqual(manifest.counts, { colors: 8, numbers: 6, textStyles: 4, components: 2 });
  });

  it("does not depend on the order Figma returns items in", async () => {
    const brand = await sampleBrand();
    const first = normalize(brand);
    const second = normalize({ ...brand, items: brand.items.toReversed() });
    assert.ok(first.ok && second.ok);
    assert.equal(first.baseline.manifest.hash, second.baseline.manifest.hash);
  });

  it("reads single-color paint styles and names the ones it skips", async () => {
    const brand = await sampleBrand();
    const style = { kind: "paintStyle" as const, id: "S:1", key: "k1" };
    const color = { r: 1, g: 0, b: 0, a: 0.5 };
    const result = normalize({
      ...brand,
      items: [
        ...brand.items,
        { ...style, name: "Alert", color },
        { ...style, name: "Sunset", color: null },
      ],
    });
    assert.ok(result.ok);
    const alert = result.baseline.tokens.find((token) => token.name === "Alert");
    assert.deepEqual(alert?.values, { Default: "#FF000080" });
    assert.deepEqual(result.skipped, ["Sunset (not a single solid color)"]);
  });

  it("reports broken aliases, repeated names and missing fonts", async () => {
    const brand = await sampleBrand();
    const broken = changeItem(brand, "color/brand/primary", {
      valuesByMode: { "1:0": { type: "VARIABLE_ALIAS", id: "gone" } },
    });
    const repeated = changeItem(broken, "space/sm", { name: "space/md" });
    const result = normalize({
      ...repeated,
      items: repeated.items.filter((item) => item.kind !== "textStyle"),
    });

    assert.ok(!result.ok);
    assert.match(result.problems.join("\n"), /color\/brand\/primary has no usable value/);
    assert.match(result.problems.join("\n"), /More than one token is called space\/md/);
    assert.match(result.problems.join("\n"), /no text styles/);
  });
});

describe("syncBaseline", () => {
  it("saves four files once and writes nothing when the brand is unchanged", async () => {
    const deps = fakeDeps();
    const first = await syncBaseline(deps, REPO);
    assert.ok(first.status === "synced");
    assert.equal(first.changes.added.length, 20);
    assert.deepEqual([...deps.saved.keys()].sort(), [
      "design/brand/components.json",
      "design/brand/fonts.json",
      "design/brand/manifest.json",
      "design/brand/tokens.json",
    ]);

    const before = new Map(deps.saved);
    const second = await syncBaseline(deps, REPO);
    assert.equal(second.status, "unchanged");
    assert.deepEqual(deps.saved, before);
  });

  it("names what changed and keeps the last good baseline when the page breaks", async () => {
    const deps = fakeDeps();
    await syncBaseline(deps, REPO);

    const brand = await sampleBrand();
    const wider = changeItem(brand, "space/xl", { valuesByMode: { "1:2": 48 } });
    const changed = await syncBaseline({ ...deps, figma: fakeDeps(wider).figma }, REPO);
    assert.ok(changed.status === "synced");
    assert.deepEqual(changed.changes, { added: [], removed: [], changed: ["space/xl"] });

    const empty = { ...brand, items: [] };
    const invalid = await syncBaseline({ ...deps, figma: fakeDeps(empty).figma }, REPO);
    assert.equal(invalid.status, "invalid");
    const kept = await readBaseline(deps.files, REPO);
    assert.deepEqual(kept?.tokens.find((token) => token.name === "space/xl")?.values, { Base: 48 });
  });

  it("joins a brand page that Figma returns in parts", async () => {
    const brand = await sampleBrand();
    const offsets: string[] = [];
    const figma: IFigmaClient = {
      simulated: true,
      async run(payload: FigmaPayload) {
        const isFirst = payload.code.includes('"offset":0,');
        offsets.push(isFirst ? "first" : "second");
        const items = isFirst ? brand.items.slice(0, 7) : brand.items.slice(7);
        return { ok: true, value: { ...brand, items, next: isFirst ? 7 : null } };
      },
    };

    const inParts = await syncBaseline({ ...fakeDeps(), figma }, REPO);
    const whole = await syncBaseline(fakeDeps(), REPO);
    assert.deepEqual(offsets, ["first", "second"]);
    assert.ok(inParts.status === "synced" && whole.status === "synced");
    assert.equal(inParts.hash, whole.hash);
  });

  it("does not call Figma while the config still holds the placeholder", async () => {
    const figma: IFigmaClient = {
      simulated: false,
      run: async () => assert.fail("Figma was called"),
    };
    const result = await syncBaseline({ ...fakeDeps(), figma }, REPO);
    assert.ok(result.status === "failed");
    assert.match(result.message, /Set brandPageUrl/);
  });

  it("passes on Figma's error and refuses unknown repositories", async () => {
    const figma: IFigmaClient = {
      simulated: true,
      run: async () => ({ ok: false, message: "Rate limit reached" }),
    };
    const result = await syncBaseline({ ...fakeDeps(), figma }, REPO);
    assert.ok(result.status === "failed");
    assert.match(result.message, /Rate limit reached/);
    assert.equal((await syncBaseline(fakeDeps(), "acme/other")).status, "failed");
  });
});

describe("tokenCodeName", () => {
  it("follows the repository's styling, unless Figma names the token", async () => {
    const result = normalize(await sampleBrand());
    assert.ok(result.ok);
    const token = result.baseline.tokens.find((entry) => entry.name === "color/surface/card");
    assert.ok(token);
    assert.equal(tokenCodeName(token, "stylex"), "tokens.colorSurfaceCard");
    assert.equal(tokenCodeName(token, "tailwind"), "(--color-surface-card)");
    assert.equal(tokenCodeName(token, "css-variables"), "var(--color-surface-card)");
    assert.equal(tokenCodeName({ ...token, webName: "var(--card)" }, "stylex"), "var(--card)");
  });
});
