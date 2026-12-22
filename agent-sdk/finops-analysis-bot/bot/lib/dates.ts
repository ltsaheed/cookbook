export type UtcWindow = {
  start: string;
  end: string;
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TREND_DAYS = 7;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function assertReportDate(reportDate: string): void {
  const match = DATE.exec(reportDate);
  if (!match) {
    throw new Error("reportDate must be YYYY-MM-DD");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const stamped = new Date(Date.UTC(year, month - 1, day));
  if (stamped.toISOString().slice(0, 10) !== reportDate) {
    throw new Error(`reportDate is not a real UTC day: ${reportDate}`);
  }
}

/** Inclusive start and exclusive end of the UTC calendar day. */
export function utcDayWindow(reportDate: string): UtcWindow {
  assertReportDate(reportDate);
  const start = new Date(`${reportDate}T00:00:00.000Z`);
  const end = new Date(start.getTime());
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * The scheduled report covers the previous complete UTC day.
 * A fire at 2026-11-30T20:00:00Z reports 2026-11-29.
 */
export function previousUtcReportDate(now: Date): string {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - 1);
  return start.toISOString().slice(0, 10);
}

/** The report day and the days before it, oldest first. */
export function trendDays(reportDate: string): string[] {
  assertReportDate(reportDate);
  return Array.from({ length: TREND_DAYS }, (_, index) => {
    const day = new Date(`${reportDate}T00:00:00.000Z`);
    day.setUTCDate(day.getUTCDate() - (TREND_DAYS - 1 - index));
    return day.toISOString().slice(0, 10);
  });
}

/** The trend days before the report day. The report day comes from its own turn rows. */
export function priorTrendWindow(reportDate: string): UtcWindow {
  const start = new Date(`${trendDays(reportDate)[0]}T00:00:00.000Z`);
  return { start: start.toISOString(), end: utcDayWindow(reportDate).start };
}

/** "Nov 29". Built by hand so no locale data can change it. */
export function shortUtcDate(day: string): string {
  assertReportDate(day);
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;
}

export function readDateArg(argv: readonly string[]): string {
  const index = argv.indexOf("--date");
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (!value) {
    throw new Error("Pass --date YYYY-MM-DD");
  }
  assertReportDate(value);
  return value;
}
