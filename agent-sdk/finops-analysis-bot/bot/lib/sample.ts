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

/** One file per sample day, and history.json for the days the trend shows before them. seed.sql is generated from the first one only. */
export const sampleFiles = ["day.json", "high-volume-day.json", "history.json"] as const;

export type SampleFileName = (typeof sampleFiles)[number];

export function readSampleFile(name: SampleFileName = "day.json"): SampleFile {
  const label = `sample-data/${name}`;
  const filePath = path.join(projectRoot(), "sample-data", name);
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be an object`);
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.turns) || !Array.isArray(record.sessions)) {
    throw new Error(`${label} needs turns and sessions arrays`);
  }
  if (typeof record.business_id !== "string" || typeof record.report_date !== "string") {
    throw new Error(`${label} needs business_id and report_date`);
  }
  return {
    business_id: record.business_id,
    report_date: record.report_date,
    turns: record.turns,
    sessions: record.sessions,
  };
}

function matches(row: unknown, businessId: string, window: UtcWindow): boolean {
  if (row === null || typeof row !== "object") return false;
  const record = row as Record<string, unknown>;
  return record.business_id === businessId && inWindow(record.started_at, window);
}

export function filterSampleTurns(businessId: string, window: UtcWindow): unknown[] {
  return sampleFiles
    .flatMap((name) => readSampleFile(name).turns)
    .filter((row) => matches(row, businessId, window));
}

export function filterSampleSessions(businessId: string, window: UtcWindow): unknown[] {
  return sampleFiles
    .flatMap((name) => readSampleFile(name).sessions)
    .filter((row) => matches(row, businessId, window));
}
