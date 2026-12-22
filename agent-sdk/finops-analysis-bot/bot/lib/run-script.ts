import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { DataSource } from "./config.js";
import { projectRoot } from "./paths.js";

const execFileAsync = promisify(execFile);

export type ScriptName = "query-turns.ts" | "query-sessions.ts" | "query-daily-spend.ts";

export type ScriptPayload = {
  reportDate: string;
  businessId: string;
  source: DataSource;
  rows: unknown[];
};

export async function runQueryScript(
  script: ScriptName,
  reportDate: string,
  env: NodeJS.ProcessEnv,
): Promise<ScriptPayload> {
  const root = projectRoot();
  const loader = path.join(root, "node_modules", "tsx", "dist", "loader.mjs");
  const childEnv: NodeJS.ProcessEnv = { ...env };
  if (!childEnv.PATH && process.env.PATH) {
    childEnv.PATH = process.env.PATH;
  }
  if (!childEnv.HOME && process.env.HOME) {
    childEnv.HOME = process.env.HOME;
  }
  childEnv.TZ = env.TZ ?? "UTC";

  let stdout = "";
  let stderr = "";
  try {
    const result = await execFileAsync(
      process.execPath,
      ["--import", loader, path.join(root, "scripts", script), "--date", reportDate],
      { cwd: root, env: childEnv, maxBuffer: 32 * 1024 * 1024 },
    );
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (error) {
    const failed = error as { stderr?: string; message?: string };
    const detail = failed.stderr?.trim() || failed.message || "script failed";
    throw new Error(detail.replace(/postgres(?:ql)?:\/\/\S+/gi, "postgresql://redacted"));
  }
  if (stderr.trim()) {
    throw new Error(stderr.trim());
  }

  const parsed: unknown = JSON.parse(stdout);
  if (parsed === null || typeof parsed !== "object" || !Array.isArray((parsed as ScriptPayload).rows)) {
    throw new Error(`${script} did not print a row payload.`);
  }

  return parsed as ScriptPayload;
}
