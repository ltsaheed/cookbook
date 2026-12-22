import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import agent from "../bot/agent.js";
import { ENV_PREFIX, loadConfig, REPORT_CRON_UTC } from "../bot/lib/config.js";
import { HIGHLIGHT_KEYS } from "../bot/lib/highlights.js";
import { projectRoot } from "../bot/lib/paths.js";
import { SECTIONS } from "../bot/lib/theme.js";
import {
  assumedSchema,
  categoryValues,
  outcomeValues,
  ticketStatusValues,
  toolOutcomeValues,
} from "../schema/assumed-schema.js";

/**
 * README.md is checked against the code so it cannot fall behind silently.
 * When one of these fails, edit README.md, not this file.
 */

type PackageJson = {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  engines: { node: string };
};

const root = projectRoot();
const readme = read("README.md");

function read(relative: string): string {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

/** Local state such as `.agent-serve/`, which `pnpm dev` leaves behind. */
const gitIgnored = new Set(
  read(".gitignore").split("\n").map((line) => line.trim().replace(/\/$/, "")).filter(Boolean),
);

/** Text under a heading, up to the next heading of the same or a higher level. */
function section(title: string, level = 2, text = readme): string {
  const marks = "#".repeat(level);
  const lines = text.split("\n");
  const start = lines.indexOf(`${marks} ${title}`);
  assert.notEqual(start, -1, `README.md has no "${marks} ${title}" heading`);
  const body: string[] = [];
  let inFence = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("```")) {
      inFence = !inFence;
    }
    if (!inFence && /^#{1,6} /.test(line) && line.indexOf(" ") <= level) {
      break;
    }
    body.push(line);
  }
  return body.join("\n");
}

/** Body rows of every Markdown table in the text, with code ticks removed. */
function tableRows(text: string): string[][] {
  const rows: string[][] = [];
  let seen = 0;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) {
      seen = 0;
      continue;
    }
    seen += 1;
    if (seen > 2) {
      rows.push(line.split("|").slice(1, -1).map((cell) => cell.trim().replace(/^`(.*)`$/, "$1")));
    }
  }
  return rows;
}

function fenced(text: string): string[] {
  return [...text.matchAll(/```[a-z]*\n([\s\S]*?)\n```/g)].map((match) => match[1] ?? "");
}

function codeSpans(text: string): string[] {
  return [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function filesUnder(relative: string, skip: ReadonlySet<string>): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const child = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) {
      found.push(...filesUnder(child, skip));
    } else {
      found.push(child);
    }
  }
  return found;
}

test("README configuration table matches bot/lib/config.ts and .env.example", () => {
  const inCode = unique(
    [...read("bot/lib/config.ts").matchAll(/required\("([A-Z_]+)"\)/g)].map((match) => `${ENV_PREFIX}${match[1]}`),
  );
  const rows = tableRows(section("Configure the agent"));
  assert.deepEqual(unique(rows.map((row) => row[0] ?? "")), inCode);
  assert.deepEqual(unique(read(".env.example").match(/FINOPS_ANALYSIS_BOT_[A-Z_]+/g) ?? []), inCode);
  for (const name of unique(readme.match(/FINOPS_ANALYSIS_BOT_[A-Z_]+/g) ?? [])) {
    assert.ok(inCode.includes(name), `README.md names ${name}, which bot/lib/config.ts does not read`);
  }
  const defaults = loadConfig({});
  const defaultOf = (name: string): string => rows.find((row) => row[0] === `${ENV_PREFIX}${name}`)?.[1] ?? "";
  assert.equal(defaultOf("BUSINESS_ID"), defaults.businessId);
  assert.equal(defaultOf("TIMEZONE"), defaults.timezone);
});

test("README names the model, HTTPS egress hosts, and secrets from bot/agent.ts", () => {
  const model = typeof agent.model === "string" ? agent.model : agent.model?.id;
  // A host:port entry is the reader's own database host, so the README does not name it.
  const httpsHosts = (agent.hosting?.egressDomains ?? []).filter((host) => !/:\d+$/.test(host));
  const named = [model ?? "", ...httpsHosts, ...(agent.hosting?.secretNames ?? [])];
  assert.ok(named.length > 1);
  for (const value of named) {
    assert.ok(readme.includes(`\`${value}\``), `README.md does not mention \`${value}\` from bot/agent.ts`);
  }
});

test("README states the cron from REPORT_CRON_UTC and no other", () => {
  for (const title of ["At a glance", "Schedule"]) {
    assert.ok(
      section(title).includes(`\`${REPORT_CRON_UTC}\``),
      `README.md "${title}" does not state the cron \`${REPORT_CRON_UTC}\``,
    );
  }
  assert.ok(section("Schedule").includes("`REPORT_CRON_UTC`"), 'README.md "Schedule" does not name REPORT_CRON_UTC');
  const stated = unique(readme.match(/\d{1,2} \d{1,2} \* \* \*/g) ?? []);
  assert.deepEqual(stated, [REPORT_CRON_UTC]);
});

test("README tools table matches bot/tools", () => {
  const files = fs.readdirSync(path.join(root, "bot", "tools")).filter((name) => name.endsWith(".ts")).sort();
  const inCode = files.map((file) => {
    const effect = /effect:\s*"([a-z]+)"/.exec(read(`bot/tools/${file}`))?.[1] ?? "write";
    return [file.replace(/\.ts$/, ""), effect];
  });
  const rows = tableRows(section("Tools")).map((row) => [row[0], row[1]]);
  assert.deepEqual(rows.sort(), inCode);
});

test("README report sections match bot/lib/theme.ts", () => {
  const rows = tableRows(section("Report sections")).map((row) => row.slice(0, 3));
  assert.deepEqual(
    rows,
    SECTIONS.map((item, index) => [String(index + 1), item.title, item.id]),
  );
});

test("README schema tables and allowed values match schema/assumed-schema.ts", () => {
  const schema = section("Assumed schema");
  for (const table of [assumedSchema.turns, assumedSchema.sessions]) {
    const rows = tableRows(section(`\`${table.table}\``, 3, schema)).map((row) => row.slice(0, 2));
    assert.deepEqual(
      rows,
      Object.values(table.columns).map((column) => [column.name, column.ddl]),
    );
  }
  const allowed = section("Allowed values", 3, schema).split("\n");
  const valuesOf = (label: string): string[] => {
    const line = allowed.find((entry) => entry.startsWith(`- \`${label}\`:`));
    assert.ok(line, `README.md allowed values has no ${label} line`);
    return codeSpans(line.slice(line.indexOf(":")));
  };
  assert.deepEqual(valuesOf("category"), [...categoryValues]);
  assert.deepEqual(valuesOf("outcome"), [...outcomeValues]);
  assert.deepEqual(valuesOf("ticket_status"), [...ticketStatusValues]);
  assert.deepEqual(valuesOf("tool_calls").slice(1), [...toolOutcomeValues]);
});

test("README Slack message matches the template, the sample, and HIGHLIGHT_KEYS", () => {
  const slack = section("Slack message");
  const blocks = fenced(slack);
  assert.equal(blocks[0], read("templates/slack-highlights.txt").trim());
  assert.equal(blocks[1], read("examples/standard-day/highlights.txt").trim());
  assert.deepEqual(
    tableRows(slack).map((row) => row[0]),
    [...HIGHLIGHT_KEYS],
  );
});

type TreeEntry = { path: string; directory: boolean; collapsed: boolean };

/** Paths listed by the Layout tree, rebuilt from the indentation of each line. */
function treeEntries(tree: string): TreeEntry[] {
  const entries: TreeEntry[] = [];
  const stack: string[] = [];
  for (const line of tree.split("\n")) {
    const match = /^((?:│   |    )*(?:├── |└── )?)(\S+)/.exec(line);
    if (!match) continue;
    const depth = (match[1] ?? "").length / 4;
    const name = match[2] ?? "";
    if (depth === 0) {
      assert.equal(name, `agent-sdk/${path.basename(root)}/`, "the Layout tree must start at this project folder");
      continue;
    }
    stack.length = depth - 1;
    const directory = name.endsWith("/");
    const entryPath = [...stack, name.replace(/\/$/, "")].join("/");
    entries.push({ path: entryPath, directory, collapsed: false });
    if (directory) stack.push(name.replace(/\/$/, ""));
  }
  for (const entry of entries) {
    entry.collapsed = entry.directory && !entries.some((other) => other.path.startsWith(`${entry.path}/`));
  }
  return entries;
}

test("README layout tree lists every file on its own line, and every listed path exists", () => {
  const onDisk = filesUnder("", gitIgnored).sort();
  const entries = treeEntries(fenced(section("Layout"))[0] ?? "");
  const collapsed = entries.filter((entry) => entry.collapsed).map((entry) => entry.path);
  assert.deepEqual(
    collapsed.filter((folder) => !folder.startsWith("examples/")),
    [],
    "only the folders under examples/ may be listed as one line",
  );
  const listedFiles = entries.filter((entry) => !entry.directory).map((entry) => entry.path);
  const covered = (file: string): boolean =>
    listedFiles.includes(file) || collapsed.some((folder) => file.startsWith(`${folder}/`));
  const missing = entries.filter((entry) => !fs.existsSync(path.join(root, entry.path))).map((entry) => entry.path);
  assert.deepEqual(
    {
      missingFromReadme: onDisk.filter((file) => !covered(file)),
      listedButGone: missing,
      folderMarkedAsFile: entries.filter((entry) => !entry.directory && fs.statSync(path.join(root, entry.path)).isDirectory()).map((entry) => entry.path),
    },
    { missingFromReadme: [], listedButGone: [], folderMarkedAsFile: [] },
  );
  for (const line of (fenced(section("Layout"))[0] ?? "").split("\n").slice(1)) {
    assert.match(line, /^[│ ├└─\s]*\S+\s{2,}\S/, `Layout line has no description: ${line}`);
  }
});

test("README intro names every top-level folder and its role", () => {
  const intro = readme.slice(0, readme.indexOf("\n## "));
  const folders = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !gitIgnored.has(entry.name))
    .map((entry) => entry.name)
    .sort();
  const named = unique(
    [...intro.matchAll(/\[`([^`]+)`\]\(([^)]+)\)/g)]
      .filter((match) => match[1] === match[2] && !match[1]?.includes("/"))
      .map((match) => match[1] ?? ""),
  );
  assert.deepEqual(named, folders);
});

test("README sections follow the CI remediation order", () => {
  const headings = [...readme.matchAll(/^## (.+)$/gm)].map((match) => match[1] ?? "");
  const expected = [
    "At a glance",
    "How it works",
    "Run the checks",
    "Run it locally",
    "Configure the agent",
    "Report sections",
    "Tools",
    "Safety",
    "Telemetry (OTLP)",
    "Tests and evals",
    "Deploy",
    "Layout",
    "Keeping this README current",
  ];
  const positions = expected.map((title) => headings.indexOf(title));
  assert.ok(positions.every((position) => position >= 0), `README.md is missing one of: ${expected.join(", ")}`);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), "README.md main sections are out of order");
  assert.ok(readme.indexOf("\n## Contents") < readme.indexOf("\n## At a glance"));
  for (const title of headings.filter((heading) => heading !== "Contents")) {
    assert.ok(readme.includes(`(#${title.toLowerCase().replace(/[^a-z0-9 _-]/g, "").trim().replace(/ /g, "-")})`), `Contents does not link "${title}"`);
  }
});

test("README flow diagram matches the schedule, the tools, and the files it names", () => {
  const flow = section("How it works");
  const diagram = fenced(flow).find((block) => block.startsWith("flowchart")) ?? "";
  assert.ok(diagram, 'README.md "How it works" has no Mermaid flowchart');
  assert.ok(flow.includes("```mermaid\nflowchart"), "the diagram must be a ```mermaid block");

  const schedule = read("bot/schedules/daily-finops.ts");
  assert.ok(diagram.includes("bot/schedules/daily-finops.ts"));
  assert.ok(diagram.includes(`cron ${REPORT_CRON_UTC}`), "the diagram does not state REPORT_CRON_UTC");
  assert.ok(schedule.includes("callTool") && !/\bsendMessage|\bsession\./.test(schedule), "the schedule must call tools without a model turn");

  const steps = [...(/const steps = \[([^\]]+)\]/.exec(schedule)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((match) => match[1] ?? "");
  const toolFiles = fs.readdirSync(path.join(root, "bot", "tools")).map((name) => name.replace(/\.ts$/, "")).sort();
  assert.deepEqual([...steps].sort(), toolFiles, "the schedule must call every tool");
  const inDiagram = steps.map((name) => diagram.indexOf(name));
  assert.ok(inDiagram.every((index) => index >= 0), "the diagram must name every tool");
  const mentionedOrder = [...diagram.matchAll(new RegExp(steps.join("|"), "g"))].map((match) => match[0]);
  assert.deepEqual([...new Set(mentionedOrder)], steps, "the diagram names the tools in a different order from the schedule");
  const numbered = [...flow.matchAll(/^\d\. It calls `([a-z_]+)`/gm)].map((match) => match[1]);
  assert.deepEqual(
    numbered.flatMap((name) => (name === "load_turn_runs" ? [name, "load_session_runs"] : [name])),
    steps,
    "the numbered steps call the tools in a different order from the schedule",
  );

  for (const match of diagram.matchAll(/\b((?:bot|scripts|sample-data|schema|templates)\/[A-Za-z0-9_./*-]+)/g)) {
    const target = match[1] ?? "";
    if (target.includes("*")) {
      const folder = path.dirname(target);
      const pattern = new RegExp(`^${path.basename(target).replace(/\./g, "\\.").replace(/\*/g, ".*")}$`);
      assert.ok(
        fs.readdirSync(path.join(root, folder)).some((name) => pattern.test(name)),
        `the diagram names ${target}, which matches no file`,
      );
    } else {
      assert.ok(fs.existsSync(path.join(root, target)), `the diagram names ${target}, which does not exist`);
    }
  }

  const classOf = (name: string): string[] =>
    (new RegExp(`^\\s*class ([A-Za-z0-9_,]+) ${name}$`, "m").exec(diagram)?.[1] ?? "").split(",").filter(Boolean);
  assert.deepEqual(classOf("model"), ["MODEL"]);
  assert.ok(classOf("code").includes("S") && !classOf("code").includes("MODEL"));
  assert.ok(classOf("ext").length > 0);
  const modelEdges = diagram.split("\n").filter((line) => /\bMODEL\b/.test(line) && /-+>|-\.->/.test(line));
  assert.ok(modelEdges.length > 0 && modelEdges.every((line) => line.includes("-.->")), "every edge from the model must be dashed");
  const model = typeof agent.model === "string" ? agent.model : agent.model?.id;
  assert.ok(diagram.includes(`Model ${model}`), "the diagram does not name the model from bot/agent.ts");
  assert.ok(flow.includes("deterministic code with no model"), "the legend for the model-free parts is missing");
});

test("README dependencies, pnpm scripts, and Node version match package.json", () => {
  const pkg = JSON.parse(read("package.json")) as PackageJson;
  const rows = tableRows(section("Dependencies")).map((row) => [row[0], row[1]]);
  assert.deepEqual(rows.sort(), Object.entries(pkg.dependencies).sort());
  for (const name of Object.keys(pkg.scripts)) {
    assert.ok(
      readme.includes(`pnpm ${name}`) || readme.includes(`pnpm run ${name}`),
      `README.md does not document \`pnpm ${name}\``,
    );
  }
  const builtIns = new Set(["install", "run"]);
  for (const match of readme.matchAll(/pnpm (?:run )?([a-z][a-z0-9:_-]*)/g)) {
    const name = match[1] ?? "";
    if (builtIns.has(name)) continue;
    assert.ok(name in pkg.scripts, `README.md names ${match[0]}, which package.json does not define`);
  }
  assert.ok(readme.includes(pkg.engines.node.replace(/^[^0-9]*/, "")), "README.md does not state the Node version");
});

test("README troubleshooting messages exist in the source", () => {
  const source = ["bot", "scripts", "schema"]
    .flatMap((folder) => filesUnder(folder, new Set()))
    .filter((file) => file.endsWith(".ts"))
    .map(read)
    .join("\n");
  const messages = tableRows(section("Troubleshooting")).map((row) => row[0] ?? "");
  assert.ok(messages.length > 0);
  for (const message of messages) {
    assert.ok(source.includes(message), `README.md troubleshooting lists "${message}", which the code no longer throws`);
  }
});

test("README links, images, and anchors resolve", () => {
  const anchors = new Set(
    [...readme.matchAll(/^#{1,6} (.+)$/gm)].map((match) =>
      (match[1] ?? "").toLowerCase().replace(/[^a-z0-9 _-]/g, "").trim().replace(/ /g, "-"),
    ),
  );
  for (const match of readme.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1] ?? "";
    if (/^https?:/.test(target)) continue;
    if (target.startsWith("#")) {
      assert.ok(anchors.has(target.slice(1)), `README.md links to ${target}, which is not a heading`);
    } else {
      assert.ok(fs.existsSync(path.join(root, target)), `README.md links to ${target}, which does not exist`);
    }
  }
});
