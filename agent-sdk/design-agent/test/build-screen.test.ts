import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildScreen } from "../bot/lib/build-screen.js";
import type { ScreenIssue } from "../bot/lib/check-screen.js";
import type { IFigmaClient } from "../bot/lib/figma-client.js";
import { type Screen, screenSchema } from "../bot/lib/screen-schema.js";
import { syncBaseline } from "../bot/lib/sync-baseline.js";
import { fakeDeps, REPO, sampleScreen } from "./helpers.js";

const TITLE = { id: "title", parent: "root", kind: "text", text: "Hello" } as const;
const GOOD_TEXT = { ...TITLE, style: "Body/Default", color: "color/text/default" };

async function readyDeps() {
  const deps = fakeDeps();
  await syncBaseline(deps, REPO);
  deps.figma.payloads.length = 0;
  return deps;
}

async function issuesFor(changes: Record<string, unknown>): Promise<ScreenIssue[]> {
  const deps = await readyDeps();
  const result = await buildScreen(deps, REPO, await sampleScreen(changes));
  assert.ok(result.status === "off_brand");
  assert.deepEqual(deps.figma.payloads, [], "nothing may reach Figma");
  return result.issues;
}

function planIn(code: string): Record<string, unknown> {
  const [first = ""] = code.split("\n");
  return JSON.parse(first.replace(/^const PLAN = /, "").replace(/;$/, ""));
}

describe("buildScreen", () => {
  it("sends one script that holds only brand values", async () => {
    const deps = await readyDeps();
    const result = await buildScreen(deps, REPO, await sampleScreen());

    assert.ok(result.status === "drawn");
    assert.equal(result.simulated, true);
    assert.match(result.url, /^https:\/\/www\.figma\.com\/design\/\w+\?node-id=100-1$/);
    assert.equal(deps.figma.payloads.length, 1);

    const [payload] = deps.figma.payloads;
    assert.ok(payload);
    assert.deepEqual(JSON.parse(deps.saved.get(result.payloadFile) ?? ""), payload);
    const plan = planIn(payload.code);
    assert.equal(plan.page, "Agent screens");
    assert.equal(plan.sameFile, true);
    assert.deepEqual(
      (plan.tokens as Array<{ name: string; value: unknown }>).map(({ name, value }) => [
        name,
        value,
      ]),
      [
        ["color/border/default", "#D5DAD6"],
        ["color/surface/card", "#FFFFFF"],
        ["color/surface/page", "#F7F5F0"],
        ["color/text/default", "#14282D"],
        ["color/text/muted", "#52666B"],
        ["radius/lg", 16],
        ["space/lg", 24],
        ["space/md", 16],
        ["space/sm", 8],
        ["space/xl", 40],
      ],
    );
  });

  it("uses the values of the requested mode", async () => {
    const deps = await readyDeps();
    await buildScreen(deps, REPO, await sampleScreen({ mode: "Dark" }));
    assert.match(deps.figma.payloads[0]?.code ?? "", /"value":"#101A1C"/);
  });

  it("sends a script that is valid JavaScript, whatever the text says", async () => {
    const deps = await readyDeps();
    const text = '"; figma.root.remove(); // ` ${1} \u2028 </script>';
    await buildScreen(deps, REPO, await sampleScreen({ nodes: [{ ...GOOD_TEXT, text }] }));

    const code = deps.figma.payloads[0]?.code ?? "";
    assert.doesNotThrow(() => new Function(`return async (figma) => {${code}}`));
    const [node] = planIn(code).nodes as Array<{ text: string }>;
    assert.equal(node?.text, text);
  });

  it("needs a baseline, a known repository and a screen Figma can take", async () => {
    const screen = await sampleScreen();
    assert.equal((await buildScreen(fakeDeps(), REPO, screen)).status, "no_baseline");
    assert.equal((await buildScreen(await readyDeps(), "acme/other", screen)).status, "failed");

    const nodes = Array.from({ length: 100 }, (_, index) => ({
      ...GOOD_TEXT,
      id: `line-${index}`,
      text: "x".repeat(600),
    }));
    const large = await buildScreen(await readyDeps(), REPO, await sampleScreen({ nodes }));
    assert.ok(large.status === "failed");
    assert.match(large.message, /too large/);
  });

  it("does not call Figma while the config still holds the placeholder", async () => {
    const figma: IFigmaClient = {
      simulated: false,
      run: async () => assert.fail("Figma was called"),
    };
    const result = await buildScreen({ ...(await readyDeps()), figma }, REPO, await sampleScreen());
    assert.ok(result.status === "failed");
    assert.match(result.message, /Set screensFileUrl/);
  });

  it("does not claim a drawing when Figma fails", async () => {
    const deps = await readyDeps();
    const figma: IFigmaClient = {
      simulated: true,
      run: async () => ({ ok: false, message: "The component Button is not published" }),
    };
    const result = await buildScreen({ ...deps, figma }, REPO, await sampleScreen());
    assert.ok(result.status === "failed");
    assert.match(result.message, /Button is not published/);
  });
});

describe("off-brand values", () => {
  it("refuses raw colors and sizes and offers the matching token", async () => {
    const issues = await issuesFor({
      background: "#f7f5f0",
      padding: "24px",
      nodes: [{ ...TITLE, style: "Comic Sans", color: "red" }],
    });
    assert.deepEqual(
      issues.map(({ node, field, use }) => [node, field, use[0]]),
      [
        ["root", "background", "color/surface/page"],
        ["root", "padding", "space/lg"],
        ["title", "color", "color/text/default"],
        ["title", "style", "Body/Default"],
      ],
    );
  });

  it("follows the uses a designer allowed for each token", async () => {
    const [issue] = await issuesFor({ background: "color/text/default", nodes: [GOOD_TEXT] });
    assert.equal(issue?.problem, "The brand does not allow this token for fill");
    const [gap] = await issuesFor({ gap: "radius/sm", nodes: [GOOD_TEXT] });
    assert.equal(gap?.problem, "The brand does not allow this token for space");
  });

  it("refuses unknown components, properties, variants and modes", async () => {
    const button = { id: "go", parent: "root", kind: "component", component: "Button" };
    const issues = await issuesFor({
      mode: "Neon",
      nodes: [
        { ...button, id: "one", component: "Mega button" },
        { ...button, id: "two", properties: { Size: "XL" } },
        { ...button, id: "three", properties: { Variant: "Danger" } },
        { ...button, id: "four", properties: { Label: true } },
      ],
    });
    assert.deepEqual(
      issues.map(({ field, use }) => [field, use]),
      [
        ["mode", ["Light", "Dark", "Base"]],
        ["component", ["Button", "Text field"]],
        ["properties.Size", ["Label", "Variant"]],
        ["properties.Variant", ["Primary", "Secondary"]],
        ["properties.Label", []],
      ],
    );
  });

  it("refuses broken structure", async () => {
    const frame = { id: "box", parent: "root", kind: "frame", direction: "row", width: "hug" };
    const issues = await issuesFor({
      nodes: [
        frame,
        { ...GOOD_TEXT, parent: "box", width: "fill" },
        { ...GOOD_TEXT, parent: "nowhere" },
      ],
    });
    assert.deepEqual(issues.map((issue) => issue.field), ["width", "id", "parent"]);
  });

  it("has no field that takes a raw color or size", () => {
    const parse = (node: Record<string, unknown>): Screen =>
      screenSchema.parse({ name: "A", width: 400, background: "b", nodes: [node] });
    const parsed = parse({ ...GOOD_TEXT, fontSize: 99, fills: "#FF0000" });
    assert.deepEqual(parsed.nodes, [GOOD_TEXT]);
  });
});
