export function assertCents(cents: number): void {
  if (!Number.isSafeInteger(cents)) {
    throw new Error(`Cost is not an integer number of cents: ${cents}`);
  }
}

/** Parse a decimal USD string into integer cents, half up. */
export function decimalToCents(value: string): number {
  const trimmed = value.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid USD amount: ${value}`);
  }
  const sign = match[1] === "-" ? -1 : 1;
  const whole = match[2] ?? "0";
  if (whole.length > 12) {
    throw new Error(`USD amount is too large: ${value}`);
  }
  const fraction = match[3] ?? "";
  const padded = `${fraction}000`;
  const cents = Number(whole) * 100 + Number(padded.slice(0, 2));
  const roundDigit = Number(padded[2] ?? "0");
  const rounded = roundDigit >= 5 ? cents + 1 : cents;
  return sign * rounded;
}

/** Integer cents as a plain decimal string, the form a cost has in a row. */
export function centsToDecimal(cents: number): string {
  assertCents(cents);
  const absolute = Math.abs(cents);
  const fraction = String(absolute % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${Math.floor(absolute / 100)}.${fraction}`;
}

export function formatUsd(cents: number): string {
  assertCents(cents);
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  const dollars = Math.floor(absolute / 100);
  const rest = absolute % 100;
  return `${sign}$${formatCount(dollars)}.${String(rest).padStart(2, "0")}`;
}

/** Four decimal places. Half up. Count zero prints $0.0000. */
export function formatAverageUsd(totalCents: number, count: number): string {
  assertCents(totalCents);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`Invalid row count: ${count}`);
  }
  if (count === 0) {
    return "$0.0000";
  }
  const sign = totalCents < 0 ? "-" : "";
  const numerator = Math.abs(totalCents) * 100;
  const quotient = Math.floor(numerator / count);
  const remainder = numerator % count;
  const rounded = remainder * 2 >= count ? quotient + 1 : quotient;
  const dollars = Math.floor(rounded / 10000);
  const fraction = rounded % 10000;
  return `${sign}$${formatCount(dollars)}.${String(fraction).padStart(4, "0")}`;
}

/** One decimal percent. Half up. Whole zero prints 0.0%. */
export function formatShare(partCents: number, wholeCents: number): string {
  assertCents(partCents);
  assertCents(wholeCents);
  if (wholeCents === 0) {
    return "0.0%";
  }
  const numerator = Math.abs(partCents) * 1000;
  const denominator = Math.abs(wholeCents);
  const quotient = Math.floor(numerator / denominator);
  const remainder = numerator % denominator;
  const rounded = remainder * 2 >= denominator ? quotient + 1 : quotient;
  const whole = Math.floor(rounded / 10);
  const fraction = rounded % 10;
  return `${whole}.${fraction}%`;
}

export function formatCount(value: number): string {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid count: ${value}`);
  }
  const sign = value < 0 ? "-" : "";
  const digits = String(Math.abs(value));
  const parts: string[] = [];
  for (let index = digits.length; index > 0; index -= 3) {
    parts.unshift(digits.slice(Math.max(0, index - 3), index));
  }
  return sign + parts.join(",");
}

/** "1 turn", "2 turns", "1,200 turns". */
export function countOf(value: number, noun: string): string {
  return `${formatCount(value)} ${noun}${value === 1 ? "" : "s"}`;
}
