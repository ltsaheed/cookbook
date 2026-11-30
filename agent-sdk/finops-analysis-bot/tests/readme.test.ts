import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import agent from "../bot/agent.js";
import { ENV_PREFIX, loadConfig, REPORT_CRON_UTC } from "../bot/lib/config.js";
import { highlightKeys } from "../bot/lib/highlights.js";
import { projectRoot } from "../bot/lib/paths.js";
import { sections } from "../bot/lib/theme.js";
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
  const rows = tableRows(section("Configuration"));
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
    sections.map((item, index) => [String(index + 1), item.title, item.id]),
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

test("README Slack message matches the template, the sample, and highlightKeys", () => {
  const slack = section("Slack message");
  const blocks = fenced(slack);
  assert.equal(blocks[0], read("templates/slack-highlights.txt").trim());
  assert.equal(blocks[1], read("examples/standard-day/highlights.txt").trim());
  assert.deepEqual(
    tableRows(slack).map((row) => row[0]),
    [...highlightKeys],
  );
});

test("README layout lists every file, and every listed file exists", () => {
  const skip = new Set([...read(".gitignore").split("\n").map((line) => line.trim()).filter(Boolean), ".gitkeep"]);
  const onDisk = filesUnder("", skip).sort();
  const listed = (fenced(section("Layout"))[0] ?? "")
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0] ?? "")
    .filter(Boolean)
    .sort();
  assert.deepEqual(
    {
      missingFromReadme: onDisk.filter((file) => !listed.includes(file)),
      listedButGone: listed.filter((file) => !onDisk.includes(file)),
    },
    { missingFromReadme: [], listedButGone: [] },
  );
});

test("README dependencies, npm scripts, and Node version match package.json", () => {
  const pkg = JSON.parse(read("package.json")) as PackageJson;
  const rows = tableRows(section("Dependencies")).map((row) => [row[0], row[1]]);
  assert.deepEqual(rows.sort(), Object.entries(pkg.dependencies).sort());
  for (const name of Object.keys(pkg.scripts)) {
    const command = name === "test" ? "npm test" : `npm run ${name}`;
    assert.ok(readme.includes(command), `README.md does not document \`${command}\``);
  }
  for (const match of readme.matchAll(/npm run ([a-z][a-z0-9:_-]*)/g)) {
    assert.ok(match[1] && match[1] in pkg.scripts, `README.md names ${match[0]}, which package.json does not define`);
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
