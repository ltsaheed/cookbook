export type UtcWindow = {
  start: string;
  end: string;
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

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

export function reportInstant(reportDate: string): Date {
  assertReportDate(reportDate);
  return new Date(`${reportDate}T20:00:00.000Z`);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** "Sunday, 29 November 2026". Built by hand so no locale data can change it. */
export function longUtcDate(reportDate: string): string {
  assertReportDate(reportDate);
  const day = new Date(`${reportDate}T00:00:00.000Z`);
  return `${WEEKDAYS[day.getUTCDay()]}, ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
}

/** "2026-11-29 00:00" from an ISO instant such as a window bound. */
export function minuteLabel(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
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
