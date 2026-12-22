import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadProject } from "@grok/agent-sdk";
import agent from "../bot/agent.js";
import artifacts from "../bot/artifacts.js";
import figma from "../bot/host-connections/figma.js";

const PROJECT_DIR = join(import.meta.dirname, "..");

test("the project loads strictly and exposes only the intended surface", async () => {
  const { info } = await loadProject(PROJECT_DIR, { strict: true });

  assert.deepEqual(info.tools.map((tool) => tool.name).sort(), [
    "ask_on_ticket",
    "build_ui",
    "read_baseline",
    "read_ticket",
    "record_design",
    "sync_baseline",
  ]);
  assert.deepEqual(info.skills.map((skill) => skill.name), ["screen-layout"]);
  assert.deepEqual(info.channels.map((channel) => channel.id).sort(), ["http", "linear", "slack"]);
  assert.deepEqual(info.hooks, []);
  assert.deepEqual([...(info.hosting?.secretNames ?? [])].sort(), [
    "LINEAR_WEBHOOK_SECRET",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    "OTEL_SERVICE_NAME",
  ]);
});

test("the model has no shell, no edits and no direct Figma connection", async () => {
  const { info } = await loadProject(PROJECT_DIR, { strict: true });
  assert.deepEqual(agent.tools, ["read"]);
  assert.equal(agent.local?.sandbox, true);
  assert.deepEqual(info.connections, []);
  assert.deepEqual("tools" in figma ? figma.tools : undefined, ["use_figma"]);
  assert.equal(artifacts.agentTool, false, "the model must not read or write feedback");
});
