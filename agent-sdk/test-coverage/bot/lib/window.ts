const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export function lookbackMs(schedule: string, now: Date): number {
  if (schedule === "daily") {
    return 24 * HOUR_MS;
  }
  return (now.getUTCDay() === 1 ? 72 : 24) * HOUR_MS;
}

export function inWindow(
  mergedAt: string | null | undefined,
  now: Date,
  lookback: number,
): boolean {
  if (mergedAt == null || mergedAt === "") {
    return false;
  }
  const merged = Date.parse(mergedAt);
  if (Number.isNaN(merged)) {
    return false;
  }
  const age = now.getTime() - merged;
  return age >= 0 && age <= lookback;
}

export function youngerThan(
  createdAt: string | null | undefined,
  now: Date,
  days: number,
): boolean {
  if (createdAt == null || createdAt === "") {
    return false;
  }
  const created = Date.parse(createdAt);
  if (Number.isNaN(created)) {
    return false;
  }
  const age = now.getTime() - created;
  return age >= 0 && age < days * DAY_MS;
}

export function windowLabel(now: Date, lookback: number): string {
  const start = new Date(now.getTime() - lookback);
  return `${start.toISOString()}/${now.toISOString()}`;
}
