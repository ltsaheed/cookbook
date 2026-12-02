import fs from "node:fs";
import path from "node:path";

import type { UtcWindow } from "./dates.js";
import { projectRoot } from "./paths.js";

export type SampleFile = {
  business_id: string;
  report_date: string;
  turns: unknown[];
  sessions: unknown[];
};

function inWindow(startedAt: unknown, window: UtcWindow): boolean {
  if (typeof startedAt !== "string") {
    return false;
  }
  const time = Date.parse(startedAt);
  if (Number.isNaN(time)) {
    return false;
  }
  return time >= Date.parse(window.start) && time < Date.parse(window.end);
}

export function readSampleFile(): SampleFile {
  const filePath = path.join(projectRoot(), "sample-data", "day.json");
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("sample-data/day.json must be an object");
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.turns) || !Array.isArray(record.sessions)) {
    throw new Error("sample-data/day.json needs turns and sessions arrays");
  }
  if (typeof record.business_id !== "string" || typeof record.report_date !== "string") {
    throw new Error("sample-data/day.json needs business_id and report_date");
  }
  return {
    business_id: record.business_id,
    report_date: record.report_date,
    turns: record.turns,
    sessions: record.sessions,
  };
}

export function filterSampleTurns(businessId: string, window: UtcWindow): unknown[] {
  return readSampleFile().turns.filter((row) => {
    if (row === null || typeof row !== "object") return false;
    const record = row as Record<string, unknown>;
    return record.business_id === businessId && inWindow(record.started_at, window);
  });
}

export function filterSampleSessions(businessId: string, window: UtcWindow): unknown[] {
  return readSampleFile().sessions.filter((row) => {
    if (row === null || typeof row !== "object") return false;
    const record = row as Record<string, unknown>;
    return record.business_id === businessId && inWindow(record.started_at, window);
  });
}
